# Y3 开发助手 0.2.0 · 本地迁移版

基于 [lzg5297/y3-dev-helper](https://github.com/lzg5297/y3-dev-helper) 的 native/index.mjs 和 y3-map-workflow，适配当前 OhMyGame。仅在 Windows 下使用。安装本地目录：`omg plugin add ./plugin --yes`（在 plugin 的父目录执行）。

打开 Y3 工程后，在项目面板选择「Y3 开发助手」。自动读取 header.project、maps 下的入口地图及注册表中的 Editor.exe。「设置」可指定地图目录、编辑器路径与助手端口。编辑器路径全局共享，地图路径和端口按项目保存。

- 启动会写入地图 script/log/helper_port.lua，若有 global_script 也会写入对应端口文件。请只运行可信项目。不要与 VSCode 助手同时启动同一张地图。
- 使用 OhMyGame 管理的 Node.js 进程维持本机游戏连接；默认查找系统 Node 或 OhMyGame 随附的 node.exe。助手日志保存在内存，停止助手后清空。关闭项目之前请先停止游戏。
- 通过「物编搜索」输入 `#关羽`、`#11037` 或 `#关羽.attack_phy`。脚本日志来自 script/.log，编辑器日志来自 LocalLog。
- 在项目内执行 `omg y3 status` 查看识别结果，`omg y3 --help` 查看命令。Lua 仅在游戏已连接后可用。
