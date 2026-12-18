---
name: y3-map-workflow
description: Y3 地图项目（Y3 编辑器）的修改、运行与验证流程：先看 y3_status，改完物编 JSON 或 Lua 脚本后用 y3_restart_game 重启，再用 y3_get_logs / y3_exec_lua 验证。当项目里有 header.project 或 maps/<关卡>/header.map 时使用。
---

# Y3 地图项目的改动与验证

Y3 编辑器自己持有内存里的地图数据，所以在磁盘上改完文件后，游戏里看到的效果要重启一次才更新（物编、UI、触发器、Lua 都适用）。不要一边等游戏热更一边继续改，直接重启最稳。

## 固定流程

1. `y3_status`：确认 `map.dir`、`map.id`、`editor.found`、`game.running`。定位失败时先看 `targetError`，不要猜路径。
2. 改文件（用自己的文件工具）：
   - 物编：`<map>/editor_table/<类型目录>/<key>.json`，例如单位 `editorunit/11037.json`。
   - 名称是数字时，它指向 `<map>/zhlanguage.json` 里的文本（值是 HTML，读取时去掉标签）。
   - 触发器/ECA：`<map>/unit|ability|.../<key>.json`、`<map>/global_trigger.json`。
   - Lua：`<map>/script/*.lua`，`require 'log.helper_port'` 会拿到助手端口。
3. `y3_restart_game` 重启，等 `y3_status` 里 `helper.clients` 有玩家，再验证。
4. 验证：`y3_get_logs`（`source: "game"` 看脚本日志，`helper` 看游戏输出）、`y3_exec_lua`（例如 `print(y3.player:get_all())`、`1+2`）。
5. 出错时只改一行/一个字段再重启，别一次改一片。

## 物编搜索

`y3_search_objects` 接受 `#关羽`、`#关羽.attack_phy`、数字 key（`#11037`）和英文字段名。
字段名用 JSON 里的英文键（如 `attack_phy`、`move_speed`），中文名不在数据里。
返回的 `file` 是相对地图目录的路径，`field` 是可用点号再取到的字段。

## 不要做的事

- 不要改 `header.map`、`*.gmp`、`header.project` 里的 id：地图 id 和关卡 id 由编辑器管理。
- 不要为了看效果去删 `script/.log/` 或 `editor_table/` 里的文件；日志可以随时清，数据不行。
- 插件只负责运行与调试，不替你打开编辑器界面；打开地图目录用面板上的按钮。

## 触发器和物编字段

需要字段含义时读 `script/y3/doc`、`script/y3-helper/meta/*.lua`（属性名）和 `script/y3/develop`。地图里 `script/y3` 是 Y3 的 Lua 库，改它会被下次初始化覆盖。
