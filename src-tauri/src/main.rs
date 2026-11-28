#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod splash;
mod business_log;
use business_log::BusinessLog;
use tauri::Manager;

use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rfd::FileDialog;
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs::{self, File}, io::{self, Write}, path::{Path, PathBuf}};
use tempfile::{NamedTempFile, TempDir};
use walkdir::WalkDir;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const PROJECT: &str = "resourcepack.project.json";

fn files(root: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for entry in WalkDir::new(root) {
        let entry = entry?;
        ensure!(!entry.file_type().is_symlink(), "目录含符号链接：{}", entry.path().display());
        if entry.file_type().is_file() { paths.push(entry.path().strip_prefix(root)?.to_owned()); }
    }
    Ok(paths)
}

fn read_json(path: &Path) -> Result<Value> {
    Ok(serde_json::from_reader(File::open(path).with_context(|| path.display().to_string())?)?)
}

fn save_json(path: &Path, value: &Value) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().context("缺少目录")?)?;
    serde_json::to_writer_pretty(&mut temp, value)?;
    temp.flush()?;
    temp.persist(path)?;
    Ok(())
}

fn import_pack(source: &Path, pack: &Path) -> Result<()> {
    if source.is_dir() {
        ensure!(!pack.canonicalize()?.starts_with(source.canonicalize()?), "导入目录不能包含目标项目");
        for relative in files(source)? {
            let target = pack.join(&relative);
            fs::create_dir_all(target.parent().unwrap())?;
            fs::copy(source.join(relative), target)?;
        }
    } else {
        let mut archive = ZipArchive::new(File::open(source)?)?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index)?;
            let target = pack.join(entry.enclosed_name().context("压缩包含无效路径")?);
            if entry.is_dir() { fs::create_dir_all(target)?; continue; }
            fs::create_dir_all(target.parent().unwrap())?;
            io::copy(&mut entry, &mut File::create_new(target)?)?;
        }
    }
    ensure!(read_json(&pack.join("pack.mcmeta"))?["pack"].is_object(), "资源包根目录需要有效的 pack.mcmeta");
    Ok(())
}

fn project_root(path: PathBuf) -> Result<PathBuf> {
    let root = if path.is_dir() { path } else {
        ensure!(path.file_name().is_some_and(|file| file == PROJECT), "请选择 {PROJECT}");
        path.parent().context("缺少项目目录")?.to_owned()
    };
    ensure!(root.join(PROJECT).is_file(), "该目录中没有 {PROJECT}");
    Ok(root)
}

fn execute(log: &BusinessLog, action: &str, root: &Path, name: &str, detail: &str) -> Result<Value> {
    let dialog = FileDialog::new();
    match action {
        "open" | "open_directory" | "initial" => {
            let selected = match action {
                "open" => dialog.add_filter("项目文件", &["json"]).pick_file(),
                "open_directory" => dialog.set_title("打开资源包项目目录").pick_folder(),
                _ => std::env::args_os().nth(1).map(PathBuf::from),
            };
            Ok(json!(selected.map(project_root).transpose()?))
        }
        "create" | "folder" | "zip" => {
            let source = match action {
                "folder" => dialog.set_title("选择要导入的资源包目录").pick_folder(),
                "zip" => dialog.add_filter("资源包", &["zip"]).pick_file(),
                _ => None,
            };
            if action != "create" && source.is_none() { return Ok(Value::Null); }
            let parent = if root.as_os_str().is_empty() {
                let Some(parent) = FileDialog::new().set_title(format!("选择项目「{name}」的存放位置")).pick_folder() else { return Ok(Value::Null) };
                parent
            } else { root.to_owned() };
            let target = parent.join(name);
            log.project(if action == "create" { "新建项目" } else { "导入项目" }, name, &target, |steps| {
            steps.run("检查目标", &target, || {
                ensure!(!name.trim().is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':']), "请输入有效项目名");
                ensure!(!target.try_exists()?, "同名项目已存在"); Ok(())
            })?;
            let stage = steps.run("创建临时目录", &parent, || Ok(TempDir::new_in(&parent)?))?;
            let pack = stage.path().join("pack");
            steps.run("创建资源目录", &pack, || Ok(fs::create_dir(&pack)?))?;
            if action == "create" {
                let assets = pack.join("assets");
                steps.run("创建素材目录", &assets, || Ok(fs::create_dir(&assets)?))?;
                let meta = pack.join("pack.mcmeta");
                steps.run("写入资源包元数据", &meta, || save_json(&meta, &json!({"pack":{"pack_format":42,"description":detail}})))?;
            } else {
                steps.run("导入资源包", &pack, || import_pack(source.as_deref().context("缺少导入来源")?, &pack))?;
            }
            let manifest = stage.path().join(PROJECT);
            steps.run("写入项目文件", &manifest, || save_json(&manifest, &json!({"name":name,"version":"1.21.3","scope":""})))?;
            steps.run("重命名为目标目录", &target, || Ok(fs::rename(stage.path(), &target)?))?;
            Ok(json!(target))
            })
        }
        "thumbnail" => {
            let pack = root.join("pack").canonicalize()?;
            let path = pack.join(detail).canonicalize()?;
            ensure!(path.starts_with(&pack) && path.extension().is_some_and(|ext| ext == "png"), "请选择项目内的 PNG 贴图");
            Ok(json!(format!("data:image/png;base64,{}", STANDARD.encode(fs::read(path)?))))
        }
        "inspect" => {
            let metadata = read_json(&root.join(PROJECT))?;
            let pack = root.join("pack");
            ensure!(pack.is_dir(), "项目缺少 pack 目录");
            let assets = pack.join("assets");
            let mut present = BTreeSet::new();
            if assets.try_exists()? {
                for entry in WalkDir::new(assets) {
                    let entry = entry?;
                    ensure!(!entry.file_type().is_symlink(), "目录含符号链接：{}", entry.path().display());
                    if entry.file_type().is_file() && entry.path().extension().is_some_and(|ext| ext == "png") {
                        present.insert(entry.path().strip_prefix(&pack)?.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
            let missing: Vec<_> = metadata["template"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|path| !present.contains(*path)).collect();
            Ok(json!({"name":metadata["name"],"scope":metadata["scope"],"template":metadata["template"].is_array(),"present":present,"missing":missing}))
        }
        "template" | "scope" => {
            let path = root.join(PROJECT);
            let mut metadata = read_json(&path)?;
            if action == "template" {
                let Some(template) = dialog.add_filter("原版客户端", &["jar"]).pick_file() else { return Ok(Value::Null) };
                let archive = ZipArchive::new(File::open(template)?)?;
                let textures: BTreeSet<_> = archive.file_names().filter(|file| file.starts_with("assets/") && file.contains("/textures/") && file.ends_with(".png")).collect();
                ensure!(!textures.is_empty(), "客户端中没有找到原版贴图");
                metadata["template"] = json!(textures);
            } else { metadata["scope"] = json!(detail); }
            save_json(&path, &metadata)?;
            Ok(json!(true))
        }
        "export" => {
            let pack = root.join("pack");
            ensure!(read_json(&pack.join("pack.mcmeta"))?["pack"].is_object(), "资源包元数据无效");
            let Some(destination) = dialog.add_filter("资源包", &["zip"]).set_file_name(format!("{name}.zip")).save_file() else { return Ok(Value::Null) };
            let parent = destination.parent().context("缺少导出目录")?;
            ensure!(!parent.canonicalize()?.starts_with(pack.canonicalize()?), "请选择资源内容目录以外的位置");
            let mut temp = NamedTempFile::new_in(parent)?;
            let mut archive = ZipWriter::new(temp.as_file_mut());
            for relative in files(&pack)? {
                archive.start_file(relative.to_string_lossy().replace('\\', "/"), SimpleFileOptions::default())?;
                io::copy(&mut File::open(pack.join(relative))?, &mut archive)?;
            }
            archive.finish()?;
            temp.persist(&destination)?;
            Ok(json!(destination))
        }
        _ => bail!("未知操作"),
    }
}

#[tauri::command]
async fn workspace_action(log: tauri::State<'_, BusinessLog>, action: String, root: PathBuf, name: String, detail: String) -> Result<Value, String> {
    let log = BusinessLog(log.0.clone());
    tauri::async_runtime::spawn_blocking(move || execute(&log, &action, &root, &name, &detail).map_err(|error| format!("{error:#}"))).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn open_business_log(log: tauri::State<'_, BusinessLog>) -> Result<(), String> {
    if !log.0.is_file() { return Err(format!("尚无可打开的业务日志：{}", log.0.display())); }
    let system = std::env::var_os("SystemRoot").ok_or("无法定位 Windows 目录")?;
    std::process::Command::new(PathBuf::from(system).join("System32/notepad.exe")).arg(&log.0).spawn().map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
fn startup_ready(window: tauri::WebviewWindow, splash: tauri::State<'_, splash::Splash>) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())?;
    splash.front();
    Ok(())
}

#[tauri::command]
fn startup_painted(splash: tauri::State<'_, splash::Splash>) { splash.close(); }

fn startup_failure(message: String) -> ! {
    rfd::MessageDialog::new().set_title("资源包工作台启动失败").set_description(message).set_level(rfd::MessageLevel::Error).show();
    std::process::exit(1)
}

fn setup_window(app: &tauri::App) -> Result<()> {
        let directory = PathBuf::from(std::env::var_os("LOCALAPPDATA").context("无法定位本地应用数据目录")?).join(&app.config().identifier);
        let directory = match fs::create_dir_all(&directory) {
            Ok(()) => directory,
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                let portable = std::env::current_exe()?.with_file_name("resource-pack-studio.data");
                fs::create_dir_all(&portable).with_context(|| format!("无法创建免安装版数据目录 {}", portable.display()))?;
                portable
            }
            Err(error) => return Err(error.into()),
        };
        app.manage(BusinessLog(directory.join("logs/business.jsonl")));
        let mut window = tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?.data_directory(directory);
        if std::env::args_os().nth(1).is_some() {
            window = window.initialization_script("window.__OPEN_RESOURCEPACK_PROJECT__ = true");
        }
        window.build()?;
        Ok(())
}

fn main() {
    let splash = splash::Splash::start(std::env::args_os().nth(1).is_some());
    let result = tauri::Builder::default().manage(splash).setup(|app| {
        if let Err(error) = setup_window(app) {
            app.state::<splash::Splash>().close();
            startup_failure(format!("无法创建主窗口：{error:#}"));
        }
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(120));
            if let Some(window) = handle.get_webview_window("main") {
                if handle.state::<splash::Splash>().pending() || matches!(window.is_visible(), Ok(false)) {
                    handle.state::<splash::Splash>().close();
                    startup_failure("主界面在两分钟内未报告就绪。请关闭程序后重试。".into());
                }
            }
        });
        Ok(())
    }).invoke_handler(tauri::generate_handler![workspace_action,open_business_log,startup_ready,startup_painted]).run(tauri::generate_context!());
    if let Err(error) = result { startup_failure(error.to_string()); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_textures_follow_paths_after_external_save() -> Result<()> {
        let workspace = TempDir::new()?;
        let log = BusinessLog(workspace.path().join("logs/business.jsonl"));
        execute(&log, "create", workspace.path(), "矿石", "测试资源包")?;
        let project = workspace.path().join("矿石");
        let texture = "assets/minecraft/textures/block/iron_ore.png";
        let file = project.join(PROJECT);
        let mut metadata = read_json(&file)?;
        metadata["template"] = json!([texture]);
        save_json(&file, &metadata)?;
        assert_eq!(execute(&log, "inspect", &project, "", "")?["missing"], json!([texture]));
        let saved = project.join("pack").join(texture);
        fs::create_dir_all(saved.parent().unwrap())?;
        fs::write(saved, [])?;
        let data = execute(&log, "inspect", &project, "", "")?;
        assert_eq!(data["missing"], json!([]));
        assert_eq!(data["present"], json!([texture]));
        Ok(())
    }

    #[test]
    fn create_log_distinguishes_commit_from_staging_failure() -> Result<()> {
        let fixture = TempDir::new()?;
        let log = BusinessLog(fixture.path().join("app/logs/business.jsonl"));
        let parent = fixture.path().join("projects");
        fs::create_dir(&parent)?;
        execute(&log, "create", &parent, "样例", "不应出现在日志中的描述")?;
        let absent = parent.join("不存在");
        let failure = execute(&log, "create", &absent, "样例", "").unwrap_err();
        assert!(failure.to_string().contains("创建临时目录"));
        let text = fs::read_to_string(&log.0)?;
        let rows = text.lines().map(serde_json::from_str::<Value>).collect::<std::result::Result<Vec<_>,_>>()?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["结果"], "成功");
        assert_eq!(rows[0]["步骤"], "重命名为目标目录");
        assert!(parent.join("样例").join(PROJECT).is_file());
        assert_eq!(rows[1]["结果"], "失败");
        assert_eq!(rows[1]["步骤"], "创建临时目录");
        assert_eq!(rows[1]["目标"], json!(absent.join("样例")));
        assert!(rows[1]["系统错误码"].is_number());
        assert!(!text.contains("不应出现在日志中的描述"));
        Ok(())
    }
}
