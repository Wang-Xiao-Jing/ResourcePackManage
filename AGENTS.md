# 项目约定

当前主开发目标是 `desktop/` 下的 Electron 工作台。仓库根目录的 Tauri 应用独立维护。

## 版本对比日志与「关于」

- 每次升版以及执行 `portable`、`installer` 或 `sync:run` 前，先在根目录 `CHANGELOG.md` 顶部补齐当前版本相对上一版的变更。用 `## [版本号] - YYYY-MM-DD` 标记版本，并按小节列出更新。
- `CHANGELOG.md` 是唯一更新日志。「关于」和打包门禁读取该文件，应用代码严禁硬编码第二份日志。
- 发版完成汇报须附上本版本相对上一版的更新摘要。

## 常用命令

- `npm --prefix desktop run build`
- `npm --prefix desktop test`
- `npm --prefix desktop run portable`
- `npm --prefix desktop run installer`
- `npm --prefix desktop run sync:run`
