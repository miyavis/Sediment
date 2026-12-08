import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 路径相对脚本自身解析，从仓库外执行也能找到桥接脚本。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** 本地假 HTTP 端点：验证 tools/call 真的经由桥接脚本打到 HTTP，而不只是本地参数校验。 */
const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/context")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, days: 7 }));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const messages = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  { jsonrpc: "2.0", id: 3, method: "ping", params: {} },
  { jsonrpc: "2.0", id: 4, method: "unknown/method", params: {} },
  { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_note", arguments: {} } },
  {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "get_daily_context", arguments: { days: 7 } },
  },
  {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "search_notes", arguments: { query: "x", mode: "fuzzy" } },
  },
  {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: { name: "manage_changes", arguments: { action: "revert" } },
  },
  {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "read_note", arguments: { path: "../escape.md" } },
  },
];

const child = spawn(process.execPath, [path.join(root, "mcp-server/index.mjs")], {
  cwd: root,
  env: { ...process.env, SEDIMENT_URL: `http://127.0.0.1:${port}`, SEDIMENT_TOKEN: "smoke-token" },
  stdio: ["pipe", "pipe", "pipe"],
});
let stdout = "";
let stderr = "";
child.stdout.setEncoding("utf8");
child.stderr.setEncoding("utf8");
child.stdout.on("data", (chunk) => { stdout += chunk; });
child.stderr.on("data", (chunk) => { stderr += chunk; });
child.stdin.end(`${messages.map((message) => JSON.stringify(message)).join("\n")}\n`);

// 子进程卡死时不能让整个 check 无限挂起：超时后强杀并按失败退出。
const WATCHDOG_MS = 60_000;
let timedOut = false;
const watchdog = setTimeout(() => {
  timedOut = true;
  child.kill("SIGKILL");
}, WATCHDOG_MS);
const status = await new Promise((resolve) => {
  child.on("error", (error) => {
    console.error(`mcp bridge failed to start: ${error.message}`);
    resolve(1);
  });
  child.on("close", resolve);
});
clearTimeout(watchdog);
await new Promise((resolve) => server.close(resolve));
if (timedOut) {
  console.error(`mcp bridge timed out after ${WATCHDOG_MS / 1000}s`);
  process.exit(1);
}
if (status !== 0) {
  console.error(stderr || "mcp bridge failed");
  process.exit(1);
}

const lines = stdout.trim().split("\n").filter(Boolean);
const parsed = lines.map((line) => JSON.parse(line));
const byId = (id) => parsed.find((message) => message.id === id);
const init = byId(1);
const list = byId(2);
const ping = byId(3);
const unknown = byId(4);
const missingArgument = byId(5);
const liveCall = byId(6);
const badEnum = byId(7);
const missingSnapshot = byId(8);
const traversalPath = byId(9);
if (!init?.result || !list?.result?.tools) {
  console.error("MCP handshake failed:", stdout);
  process.exit(1);
}
if (!ping?.result || unknown?.error?.code !== -32601) {
  console.error("MCP lifecycle smoke failed:", stdout);
  process.exit(1);
}

const requiredTools = [
  "get_daily_context",
  "get_active_context",
  "search_notes",
  "list_notes",
  "read_note",
  "write_note",
  "patch_note",
  "add_memo",
  "add_knowledge",
  "record_work_log",
  "manage_tasks",
  "manage_changes",
  "get_change_timeline",
  "get_workspace_state",
];
const names = new Set(list.result.tools.map((tool) => tool.name));
const missingTools = requiredTools.filter((name) => !names.has(name));
if (missingTools.length > 0) {
  console.error(`MCP tool inventory missing: ${missingTools.join(", ")}`);
  process.exit(1);
}
if (list.result.tools.length !== 14) {
  console.error(`MCP public tool count expected 14, got ${list.result.tools.length}`);
  process.exit(1);
}
const removedTools = [
  "create_note",
  "append_note",
  "list_agent_changes",
  "revert_agent_change",
  "claim_agent_task",
  "complete_agent_task",
];
const unexpectedlyPresent = removedTools.filter((name) => names.has(name));
if (unexpectedlyPresent.length > 0) {
  console.error(`Removed MCP tools still exposed: ${unexpectedlyPresent.join(", ")}`);
  process.exit(1);
}
if (!missingArgument?.result?.isError || !missingArgument.result.content?.[0]?.text?.includes("缺少必填参数")) {
  console.error("MCP required-argument validation failed:", stdout);
  process.exit(1);
}
if (!liveCall?.result?.content?.[0]?.text?.includes('"ok": true')) {
  console.error("MCP tools/call did not reach the HTTP endpoint:", stdout);
  process.exit(1);
}
if (!badEnum?.result?.isError || !badEnum.result.content?.[0]?.text?.includes("不支持")) {
  console.error("MCP enum validation failed:", stdout);
  process.exit(1);
}
if (!missingSnapshot?.result?.isError || !missingSnapshot.result.content?.[0]?.text?.includes("snapshotId")) {
  console.error("MCP implicit required-argument validation failed:", stdout);
  process.exit(1);
}
if (!traversalPath?.result?.isError || !traversalPath.result.content?.[0]?.text?.includes("非法路径参数")) {
  console.error("MCP path traversal guard failed:", stdout);
  process.exit(1);
}

console.log(`MCP OK — ${list.result.tools.length} tools:`);
console.log(list.result.tools.map((tool) => `  - ${tool.name}`).join("\n"));
