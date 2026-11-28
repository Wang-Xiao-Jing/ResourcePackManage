use anyhow::{Context, Result};
use serde_json::json;
use std::{fs::{self, OpenOptions}, io::{self, Write}, path::{Path, PathBuf}};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub struct BusinessLog(pub PathBuf);

pub struct Steps {
    completed: Vec<&'static str>,
    current: &'static str,
    path: PathBuf,
}

impl Steps {
    pub fn run<T>(&mut self, label: &'static str, path: &Path, work: impl FnOnce() -> Result<T>) -> Result<T> {
        self.current = label;
        self.path = path.to_owned();
        let value = work().with_context(|| format!("{label}：{}", path.display()))?;
        self.completed.push(label);
        Ok(value)
    }
}

impl BusinessLog {
    pub fn project<T>(&self, operation: &str, name: &str, target: &Path, work: impl FnOnce(&mut Steps) -> Result<T>) -> Result<T> {
        let mut steps = Steps { completed: Vec::new(), current: "开始", path: target.to_owned() };
        let result = work(&mut steps);
        let error = result.as_ref().err();
        let message = error.map(|cause| format!("{cause:#}"));
        let code = error.and_then(|cause| cause.chain().filter_map(|source| source.downcast_ref::<io::Error>()).find_map(io::Error::raw_os_error))
            .or_else(|| message.as_deref()?.rsplit_once("(os error ")?.1.split_once(')')?.0.parse().ok());
        let append = || -> Result<()> {
            let entry = json!({"时间":OffsetDateTime::now_utc().format(&Rfc3339)?,"操作":operation,"项目名":name,"目标":target,"已完成":steps.completed,"步骤":steps.current,"步骤路径":steps.path,"结果":if result.is_ok(){"成功"}else{"失败"},"系统错误码":code,"错误":message});
            fs::create_dir_all(self.0.parent().context("缺少日志目录")?)?;
            OpenOptions::new().append(true).create(true).open(&self.0)?.write_all(format!("{entry}\n").as_bytes())?;
            Ok(())
        };
        if let Err(failure) = append() {
            anyhow::bail!("{}；业务日志未能写入 {}：{failure:#}", message.as_deref().unwrap_or("项目已创建"), self.0.display());
        }
        result
    }
}
