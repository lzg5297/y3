// OhMyGame 版 Y3 开发助手：启动游戏、实时日志、Lua 控制台、物编搜索。
// 与 Y3-Helper 的“游戏 -> 开发助手”协议兼容：本插件在 127.0.0.1 监听，
// 把端口写进 <map>/script/log/helper_port.lua，游戏启动后自己连上来。
import net from "node:net";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { existsSync } from "node:fs";
import { execFile, spawn } from "node:child_process";

const LOCAL_HOST = "127.0.0.1";
const MAX_HELPER_LINES = 3000;
const OBJECT_TYPES = [
  ["unit", "editorunit", "单位"],
  ["ability", "abilityall", "技能"],
  ["item", "editoritem", "物品"],
  ["modifier", "modifierall", "魔法效果"],
  ["destructible", "editordestructible", "可破坏物"],
  ["projectile", "projectileall", "投射物"],
  ["tech", "technologyall", "科技"],
  ["decoration", "editordecoration", "装饰物"],
  ["sound", "soundall", "声音"],
  ["state", "stateall", "状态"],
  ["store", "storeall", "商店"],
  ["physics", "editorphysicsobject", "物理对象"],
];

import { AsyncLocalStorage } from 'node:async_hooks';
const contexts = new AsyncLocalStorage();
let server;
let serverPort = 0;
let serverError = "";
const connections = new Set();
const pendingRequests = new Map();
const helperLines = [];
let lineSeq = 0;
let nextRequestId = 1;
const launchedGames = new Map();
let targetCache = { key: "", at: 0, value: null };

// ---------------------------------------------------------------- utilities

function config() {
  return contexts.getStore().configuration;
}

function projectFolder() {
  return contexts.getStore().root;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function addLine(text) {
  const message = String(text ?? "").replace(/\r\n/g, "\n");
  for (const part of message.split("\n")) {
    lineSeq += 1;
    helperLines.push({ seq: lineSeq, at: timestamp(), text: part });
  }
  if (helperLines.length > MAX_HELPER_LINES) {
    helperLines.splice(0, helperLines.length - MAX_HELPER_LINES);
  }
}

async function readText(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return "";
  }
}

async function readJson(file) {
  const text = await readText(file);
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function runFile(file, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true, encoding: "buffer" }, (error, stdout, stderr) => {
      const out = new TextDecoder('gbk').decode(stdout);
      if (error) {
        reject(error);
        return;
      }
      resolve(out);
    });
  });
}

// ------------------------------------------------------- project / map lookup

function findProjectDir(startDir) {
  let dir = startDir;
  for (let i = 0; i < 20; i += 1) {
    if (existsSync(path.join(dir, "header.project"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "";
}

async function readMapId(mapDir) {
  const text = await readText(path.join(mapDir, "header.map"));
  const match = text.match(/"id"\s*:\s*"?(\d+)/);
  return match ? match[1] : "";
}

async function listProjectMaps(projectDir) {
  const dir = path.join(projectDir, "maps");
  const maps = [];
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return maps;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const mapDir = path.join(dir, entry.name);
    if (!existsSync(path.join(mapDir, "header.map"))) continue;
    maps.push({ name: entry.name, dir: mapDir, id: await readMapId(mapDir) });
  }
  return maps;
}

async function readEntryMapId(projectDir) {
  const text = await readText(path.join(projectDir, "header.project"));
  const match = text.match(/"entry_map"\s*:\s*\{[\s\S]{0,600}?"id"\s*:\s*"?(\d+)/);
  return match ? match[1] : "";
}

async function targetFromDir(dir) {
  if (!dir || !existsSync(dir)) return null;
  if (existsSync(path.join(dir, "header.map"))) {
    const projectDir = findProjectDir(path.dirname(dir));
    return {
      mapDir: dir,
      mapName: path.basename(dir),
      mapId: await readMapId(dir),
      projectDir,
      projectName: projectDir ? path.basename(projectDir) : path.basename(path.dirname(dir)),
      maps: [],
    };
  }
  if (existsSync(path.join(dir, "header.project"))) {
    const maps = await listProjectMaps(dir);
    const entryId = await readEntryMapId(dir);
    const map = maps.find((item) => item.id === entryId) ?? maps[0] ?? null;
    return {
      projectDir: dir,
      projectName: path.basename(dir),
      mapDir: map?.dir ?? "",
      mapName: map?.name ?? "",
      mapId: map?.id ?? "",
      maps: maps.map((item) => ({ name: item.name, id: item.id })),
    };
  }
  return null;
}

async function resolveTarget(force = false) {
  const root = projectFolder();
  if (!root) {
    return { error: "当前项目没有文件夹，无法定位 Y3 地图。", projectDir: "", mapDir: "" };
  }
  const key = `${root}|${config().mapPath ?? ""}`;
  if (!force && targetCache.key === key && Date.now() - targetCache.at < 5000) {
    return targetCache.value;
  }
  const override = String(config().mapPath ?? "").trim();
  let value = null;
  if (override) {
    const dir = path.isAbsolute(override) ? override : path.resolve(root, override);
    value = await targetFromDir(dir);
    if (!value) {
      value = { error: `地图目录不可用：${dir}（需要 header.map）`, projectDir: "", mapDir: "" };
    }
  } else {
    value = await targetFromDir(root);
    if (!value || !value.mapDir) {
      const mapsDir = path.join(root, "maps");
      let entries = [];
      try {
        entries = await fsp.readdir(mapsDir, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = await targetFromDir(path.join(mapsDir, entry.name));
        if (candidate?.mapDir) {
          value = candidate;
          break;
        }
      }
    }
    if (!value) {
      value = { error: "没找到 Y3 地图：项目里需要 header.project/maps 或 header.map。", projectDir: "", mapDir: "" };
    }
  }
  targetCache = { key, at: Date.now(), value };
  return value;
}

async function resolveEditorPath() {
  const configured = String(config().editorPath ?? "").trim();
  if (configured) {
    const file = path.isAbsolute(configured) ? configured : path.resolve(projectFolder(), configured);
    if (/Editor\.exe$/i.test(file) && existsSync(file)) return { path: file };
    return { error: `设置里的编辑器路径不可用：${file}` };
  }
  try {
    const out = await runFile("reg.exe", ["query", "HKLM\\SOFTWARE\\Classes\\y3editor", "/ve"], 12000);
    const match = out.match(/REG_SZ\s+([^\r\n]+)/);
    const file = match?.[1]?.trim().replace(/^"|"$/g, "");
    if (file && /Editor\.exe$/i.test(file) && existsSync(file)) return { path: file };
  } catch {
    // 注册表里没有，交给下面的提示
  }
  return { error: "没找到 Y3 编辑器。请在插件设置里填写 Editor.exe 的完整路径。" };
}

function gameExeFromEditor(editorPath) {
  return path.join(path.dirname(editorPath), "Engine", "Binaries", "Win64", "Game_x64h.exe");
}

// -------------------------------------------------------- helper TCP protocol

function frame(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

function reply(connection, id, result, error) {
  if (id === undefined || id === null) return;
  try {
    connection.socket.write(frame({ id, result, error }));
  } catch {
    // 连接已断开
  }
}

function handleGameMessage(connection, message) {
  if (message && typeof message.method === "string") {
    const params = message.params ?? {};
    switch (message.method) {
      case "print":
        addLine(params.message ?? "");
        reply(connection, message.id, null);
        return;
      case "updatePlayer":
        connection.name = String(params.name ?? "游戏");
        connection.playerId = params.id ?? null;
        connection.multiMode = params.multiMode === true;
        addLine(`已连接：${connection.name}【${connection.playerId ?? "?"}】${connection.multiMode ? "（多开）" : ""}`);
        reply(connection, message.id, null);
        return;
      case "prepareForRestart":
        connection.restartRequested = true;
        reply(connection, message.id, null);
        return;
      case "command":
        // 游戏要求编辑器执行命令（VSCode 专有），OhMyGame 里没有对应命令。
        reply(connection, message.id, null);
        return;
      case "showInputBox":
        reply(connection, message.id, null);
        return;
      case "inputBoxValidate":
        reply(connection, message.id, null);
        return;
      case "createTreeView":
      case "removeTreeView":
      case "refreshTreeNode":
      case "changeTreeNodeVisible":
      case "clickTreeNode":
      case "changeTreeNodeExpanded":
      case "changeTreeNodeCheckBox":
      case "createTracy":
        reply(connection, message.id, null);
        return;
      default:
        reply(connection, message.id, null, `OhMyGame 开发助手不支持：${message.method}`);
    }
    return;
  }
  if (message && message.id !== undefined) {
    const waiting = pendingRequests.get(message.id);
    if (waiting) {
      pendingRequests.delete(message.id);
      waiting.resolve({ result: message.result, error: message.error });
    }
  }
}

function onSocketData(connection, chunk) {
  connection.buffer = Buffer.concat([connection.buffer, chunk]);
  while (connection.buffer.length >= 4) {
    const length = connection.buffer.readUInt32BE(0);
    if (length > 8 * 1024 * 1024) {
      connection.buffer = Buffer.alloc(0);
      addLine("收到异常大的数据包，已丢弃该连接的数据。");
      return;
    }
    if (connection.buffer.length < 4 + length) return;
    const body = connection.buffer.subarray(4, 4 + length).toString("utf8");
    connection.buffer = connection.buffer.subarray(4 + length);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      continue;
    }
    handleGameMessage(connection, message);
  }
}

function createHelperServer(port) {
  return new Promise((resolve, reject) => {
    const instance = net.createServer((socket) => {
      const connection = { socket, buffer: Buffer.alloc(0), name: "游戏", playerId: null, multiMode: false };
      connections.add(connection);
      addLine("游戏已连接到开发助手。");
      socket.on("data", (chunk) => onSocketData(connection, chunk));
      socket.on("close", () => {
        connections.delete(connection);
        addLine(`连接断开：${connection.name}`);
      });
      socket.on("error", () => {
        connections.delete(connection);
      });
    });
    instance.once("error", reject);
    instance.once("listening", () => {
      instance.off("error", reject);
      instance.on("error", (error) => {
        serverError = String(error?.message ?? error);
      });
      resolve(instance);
    });
    instance.listen(port, LOCAL_HOST);
  });
}

async function ensureServer() {
  if (server) return serverPort;
  const requested = Number.parseInt(String(config().helperPort ?? "0"), 10);
  const preferred = Number.isFinite(requested) && requested > 0 && requested < 65536 ? requested : 0;
  try {
    server = await createHelperServer(preferred);
  } catch (error) {
    if (preferred === 0) {
      serverError = String(error?.message ?? error);
      throw new Error(`开发助手端口监听失败：${serverError}`);
    }
    server = await createHelperServer(0);
  }
  serverPort = server.address().port;
  serverError = "";
  addLine(`开发助手已监听 ${LOCAL_HOST}:${serverPort}，启动游戏后会自动连接。`);
  return serverPort;
}

async function writeHelperPort(target) {
  const port = await ensureServer();
  if (!target?.mapDir) return port;
  const files = [path.join(target.mapDir, "script", "log", "helper_port.lua")];
  if (target.projectDir) {
    const globalScript = path.join(target.projectDir, "global_script");
    if (existsSync(globalScript)) files.push(path.join(globalScript, "log", "helper_port.lua"));
  }
  for (const file of files) {
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, `return ${port}`, "utf8");
    } catch (error) {
      throw new Error(`写入端口文件失败：${file}：${error?.message ?? error}`);
    }
  }
  return port;
}

function connectedGame() {
  for (const connection of connections) {
    if (connection.playerId !== null || connection.name !== "游戏") return connection;
  }
  return connections.values().next().value ?? null;
}

function requestGame(method, params, timeoutMs = 8000) {
  const connection = connectedGame();
  if (!connection) return Promise.resolve({ error: "没有已连接的游戏，先用助手启动游戏。" });
  const id = nextRequestId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      resolve({ error: "游戏没有在超时前回执。" });
    }, timeoutMs);
    pendingRequests.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
    });
    try {
      connection.socket.write(frame({ method, id, params }));
    } catch (error) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      resolve({ error: String(error?.message ?? error) });
    }
  });
}

// ------------------------------------------------------------------- launching

async function launchGame(input = {}) {
  const target = await resolveTarget(true);
  if (target.error) throw new Error(target.error);
  if (!target.mapDir || !target.mapId) throw new Error("没有可启动的地图（缺少 header.map 或 level id）。");
  const editor = await resolveEditorPath();
  if (editor.error) throw new Error(editor.error);
  const gameExe = gameExeFromEditor(editor.path);
  if (!existsSync(gameExe)) throw new Error(`没找到游戏程序：${gameExe}`);

  const port = await writeHelperPort(target);

  const projectForLaunch = target.projectDir || target.mapDir;
  const pythonArgs = [
    "type@editor_game",
    "subtype@editor_game",
    `editor_map_path@${projectForLaunch}`,
    `level_id@${target.mapId}`,
    "release@true",
    "lua_dummy@sp ce",
  ];
  const extra = input?.luaArgs && typeof input.luaArgs === "object" ? input.luaArgs : {};
  for (const [key, value] of Object.entries(extra)) {
    pythonArgs.push(`${key}@${value}`);
  }
  const args = [
    "--dx11",
    "--start=Python",
    `--python-args=${pythonArgs.join(",")}`,
    "--plugin-config=Plugins-PyQt",
    "--console",
    "--luaconsole",
  ];

  const child = spawn(gameExe, args, {
    cwd: path.dirname(gameExe),
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.on("error", (error) => {
    addLine(`启动游戏失败：${error?.message ?? error}`);
    launchedGames.delete(child.pid);
  });
  child.on("exit", () => {
    launchedGames.delete(child.pid);
    addLine("游戏进程已退出。");
  });
  await new Promise((resolve,reject)=>{child.once('spawn',resolve); child.once('error',reject)});
  child.unref();
  launchedGames.set(child.pid, { pid: child.pid, at: Date.now(), mapDir: target.mapDir });
  addLine(`正在启动游戏：${target.projectName}/${target.mapName}（端口 ${port}，进程 ${child.pid}）`);

  return {
    launched: true,
    pid: child.pid,
    port,
    project: projectForLaunch,
    map: { name: target.mapName, dir: target.mapDir, id: target.mapId },
    editor: editor.path,
    note: "游戏启动后会自动连上开发助手；日志区可以看到连接信息。",
  };
}

async function stopGame() {
  const pids = [...launchedGames.keys()];
  if (pids.length === 0) return { stopped: 0, note: "没有由本插件启动的游戏进程。" };
  let stopped = 0;
  for (const pid of pids) {
    try {
      await runFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], 15000);
      stopped += 1;
    } catch (error) {
      if (launchedGames.has(pid)) throw new Error(`停止游戏失败：${error.message}`);
    }
    launchedGames.delete(pid);
  }
  addLine(`已结束 ${stopped} 个游戏进程。`);
  return { stopped };
}

async function restartGame(input = {}) {
  const stopped = await stopGame();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const launched = await launchGame(input);
  return { ...launched, stopped: stopped.stopped };
}

// ----------------------------------------------------------------------- logs

async function tailFile(file, lineCount) {
  const text = await readText(file);
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  return lines.slice(Math.max(0, lines.length - lineCount));
}

async function newestFiles(dir, filter, max = 2) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !filter(entry.name)) continue;
    const file = path.join(dir, entry.name);
    try {
      const stat = await fsp.stat(file);
      files.push({ name: entry.name, file, at: stat.mtimeMs, size: stat.size });
    } catch {
      // 忽略
    }
  }
  files.sort((a, b) => b.at - a.at);
  return files.slice(0, max);
}

function findEditorLogDir(target) {
  if (!target.projectDir) return "";
  let dir = target.projectDir;
  for (let i = 0; i < 5; i += 1) {
    const candidate = path.join(dir, "LocalLog");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "";
}

async function getLogs(input = {}) {
  const source = input.source ?? "helper";
  const count = Math.min(Math.max(Number(input.lines ?? 120), 1), 2000);
  if (source === "helper") {
    const lines = helperLines.slice(-count);
    return {
      source,
      lines: lines.length,
      text: lines.map((line) => `${line.at} ${line.text}`).join("\n"),
    };
  }
  const target = await resolveTarget();
  if (target.error || !target.mapDir) throw new Error(target.error ?? "没有定位到地图。");
  let files = [];
  if (source === "game") {
    files = await newestFiles(path.join(target.mapDir, "script", ".log"), (name) => name.endsWith(".log"), 2);
  } else {
    const dir = findEditorLogDir(target);
    if (!dir) throw new Error("没找到编辑器日志目录 LocalLog。");
    files = await newestFiles(dir, (name) => name.endsWith(".log"), 1);
  }
  if (files.length === 0) {
    return { source, lines: 0, text: "", note: source === "game" ? "还没有游戏脚本日志。" : "还没有编辑器日志。" };
  }
  const chunks = [];
  for (const item of files.slice().reverse()) {
    const lines = await tailFile(item.file, count);
    chunks.push(`=== ${item.name} ===`);
    chunks.push(...lines);
  }
  return { source, lines: chunks.length, files: files.map((item) => item.file), text: chunks.join("\n") };
}

// ------------------------------------------------------------------- 物编搜索

const objectCache = new Map();
const namesCache = new Map();

function cleanText(value) {
  return String(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

async function loadNames(mapDir) {
  const file = path.join(mapDir, "zhlanguage.json");
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return {};
  }
  const cached = namesCache.get(mapDir);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.names;
  const names = (await readJson(file)) ?? {};
  namesCache.set(mapDir, { mtimeMs: stat.mtimeMs, names });
  return names;
}

async function loadObject(file) {
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return null;
  }
  const cached = objectCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
  const data = await readJson(file);
  if (!data || typeof data !== "object") return null;
  objectCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
  return data;
}

function objectName(object, names) {
  const raw = object?.name ?? object?.editor_name ?? object?.display_name;
  if (typeof raw === "number") return cleanText(names[String(raw)] ?? "");
  if (typeof raw === "string") {
    if (/^-?\d+$/.test(raw.trim())) return cleanText(names[raw.trim()] ?? "");
    return cleanText(raw);
  }
  return "";
}

function resolveField(object, fieldPath) {
  const segments = String(fieldPath).split(/[./]/).filter(Boolean);
  if (segments.length === 0) return null;
  let node = object;
  const used = [];
  for (const segment of segments) {
    if (!node || typeof node !== "object") return null;
    let key = segment;
    if (!Object.hasOwn(node,key)) {
      const normalized = segment.replace(/_/g, "").toLowerCase();
      key = Object.keys(node).find(
        (candidate) => candidate.replace(/_/g, "").toLowerCase() === normalized,
      );
      if (!key) return null;
    }
    node = node[key];
    used.push(key);
  }
  return { path: used.join("."), value: node };
}

function formatValue(value) {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return String(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = JSON.stringify(value);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

async function searchObjects(input = {}) {
  const rawQuery = String(input.query ?? "").trim();
  const limit = Math.min(Math.max(Number(input.limit ?? 15), 1), 100);
  if (!rawQuery) throw new Error("请输入搜索内容，例如 #关羽 或 #关羽.attack_phy。");
  const target = await resolveTarget();
  if (target.error || !target.mapDir) throw new Error(target.error ?? "没有定位到地图。");

  const query = rawQuery.startsWith("#") ? rawQuery.slice(1) : rawQuery;
  const names = await loadNames(target.mapDir);
  const splits = [query];
  for (let index = query.length - 1; index > 0; index -= 1) {
    const char = query[index];
    if (char === "." || char === "/") {
      splits.push(query.slice(0, index), query.slice(index + 1));
    }
  }
  const attempts = [];
  if (splits.length === 1) {
    attempts.push({ name: query, field: "" });
  } else {
    for (let index = 1; index < splits.length; index += 2) {
      attempts.push({ name: splits[index], field: splits[index + 1] ?? "" });
    }
  }

  const results = [];
  let scanned = 0;
  let truncated = false;

  outer: for (const [typeId, dirName, typeLabel] of OBJECT_TYPES) {
    const dir = path.join(target.mapDir, "editor_table", dirName);
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
    files.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    for (const entry of files) {
      scanned += 1;
      if (scanned > 6000) {
        truncated = true;
        break outer;
      }
      const file = path.join(dir, entry.name);
      const object = await loadObject(file);
      if (!object) continue;
      const id = entry.name.replace(/\.json$/i, "");
      const key = String(object.key ?? object._ref_ ?? object.uid ?? id);
      const name = objectName(object, names);
      const haystack = `${name}\n${id}\n${key}`;
      for (const attempt of attempts) {
        const needle = attempt.name.trim();
        const matches = needle === "" || haystack.includes(needle) || (needle.length > 1 && name.includes(needle));
        if (!matches) continue;
        if (!attempt.field) {
          results.push({
            type: typeId,
            typeLabel,
            id,
            key,
            name: name || "(未命名)",
            file: path.relative(target.mapDir, file).replace(/\\/g, "/"),
          });
          break;
        }
        const field = resolveField(object, attempt.field);
        if (!field) continue;
        results.push({
          type: typeId,
          typeLabel,
          id,
          key,
          name: name || "(未命名)",
          field: field.path,
          value: formatValue(field.value),
          file: path.relative(target.mapDir, file).replace(/\\/g, "/"),
        });
        break;
      }
      if (results.length >= limit) {
        truncated = true;
        break outer;
      }
    }
  }

  return {
    query: rawQuery,
    map: target.mapName,
    scanned,
    truncated,
    count: results.length,
    results,
  };
}

// --------------------------------------------------------------------- status

function gameProcesses() {
  return [...launchedGames.values()].map((item) => ({
    pid: item.pid,
    mapDir: item.mapDir,
    startedAt: new Date(item.at).toISOString(),
  }));
}

async function buildStatus() {
  const target = await resolveTarget();
  const editor = await resolveEditorPath();
  const games = gameProcesses();
  return {
    project: target.projectDir
      ? { folder: target.projectDir, name: target.projectName, maps: target.maps ?? [] }
      : null,
    map: target.mapDir
      ? { name: target.mapName, dir: target.mapDir, id: target.mapId }
      : null,
    targetError: target.error ?? "",
    editor: { path: editor.path ?? "", found: !editor.error, error: editor.error ?? "" },
    helper: {
      port: serverPort,
      listening: Boolean(server),
      error: serverError,
      clients: [...connections].map((connection) => ({
        name: connection.name,
        playerId: connection.playerId,
        multiMode: connection.multiMode,
      })),
      bufferedLines: helperLines.length,
    },
    game: { running: games.length > 0, processes: games },
    cloudScript: Boolean(target.projectDir && existsSync(path.join(target.projectDir, "cloud_script"))),
    logCursor: lineSeq,
    note: "游戏连上后可用 Lua 控制台和实时日志；改动物编/脚本后重启游戏验证。",
  };
}


// ------------------------------------------------------------------ activation

const actions = new Map();
export function invoke(root,configuration,name,input) {
  return contexts.run({root,configuration},()=>actions.get(name)(input));
}
function activate(ctx) {

  ctx.registerTool("y3_status", async () => buildStatus());

  ctx.registerTool("y3_launch_game", async (input, call) => {
    call?.progress?.("正在启动 Y3 游戏…");
    return launchGame(input ?? {});
  });

  ctx.registerTool("y3_stop_game", async () => stopGame());

  ctx.registerTool("y3_restart_game", async (input, call) => {
    call?.progress?.("正在重启 Y3 游戏…");
    return restartGame(input ?? {});
  });

  ctx.registerTool("y3_get_logs", async (input) => getLogs(input ?? {}));

  ctx.registerTool("y3_exec_lua", async (input) => {
    const code = String(input?.code ?? "").trim();
    if (!code) throw new Error("code 不能为空。");
    const connection = connectedGame();
    if (!connection) throw new Error("没有已连接的游戏，先用 y3_launch_game 启动游戏。");
    const response = await requestGame("command", { data: code }, 8000);
    return {
      sent: !response.error,
      error: response.error ?? "",
      player: connection.name,
      note: response.error ? "" : "命令已发给游戏，输出会出现在 y3_get_logs 的 helper 日志里。",
    };
  });

  ctx.registerTool("y3_search_objects", async (input) => searchObjects(input ?? {}));

  ctx.registerTool("y3_open_folder", async () => {
    const target = await resolveTarget();
    if (target.error || !target.mapDir) throw new Error(target.error ?? "没有定位到地图。");
    const child = spawn("explorer.exe", [target.mapDir], { detached: true, stdio: "ignore" });
    await new Promise((resolve,reject)=>{child.once('spawn',resolve); child.once('error',reject)});
    child.unref();
    return { opened: target.mapDir };
  });

}
activate({
  registerTool(name,fn){actions.set(name.slice(3),fn)}
});
