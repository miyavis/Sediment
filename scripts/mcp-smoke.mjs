import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonLines } from "./jsonl.mjs";

// 路径相对脚本自身解析，从仓库外执行也能找到桥接脚本。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** 本地假 HTTP 端点：验证 tools/call 真的经由桥接脚本打到 HTTP，而不只是本地参数校验。 */
const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/context")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, days: 7 }));
    return;
  }
  // 待审状态查询：必须真的打到 GET /pending，并把 id 原样带过去。
  if (req.url?.startsWith("/pending")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify([{ id: new URL(req.url, "http://127.0.0.1").searchParams.get("id") ?? "", status: "pending" }]));
    return;
  }
  // 模拟插件侧的门禁拒绝：HTTP 403 + 业务错误码必须原样透到 Agent 侧。
  if (req.url?.startsWith("/note")) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "访问被拒绝：私有/a.md 位于黑名单目录", code: "FORBIDDEN" }));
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
  {
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: { name: "read_note", arguments: { path: "notes/a.md" } },
  },
  {
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "get_pending_status", arguments: { id: "pw-1" } },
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

let parsed;
try {
  parsed = parseJsonLines(stdout);
} catch (error) {
  // 桥接脚本往 stdout 混进非 JSON 行（日志、警告）时，必须指出是哪一行而不是抛裸 SyntaxError。
  console.error(`mcp bridge emitted a non-JSON line: ${error instanceof Error ? error.message : String(error)}`);
  console.error("mcp bridge raw stdout:", stdout);
  process.exit(1);
}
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
const httpErrorCode = byId(10);
const pendingStatus = byId(11);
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
  "get_pending_status",
];
const names = new Set(list.result.tools.map((tool) => tool.name));
const missingTools = requiredTools.filter((name) => !names.has(name));
if (missingTools.length > 0) {
  console.error(`MCP tool inventory missing: ${missingTools.join(", ")}`);
  process.exit(1);
}
if (list.result.tools.length !== 15) {
  console.error(`MCP public tool count expected 15, got ${list.result.tools.length}`);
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
// HTTP 层的错误码/状态码必须保留到 Agent 侧，否则 400/403/409 只剩一句文本。
if (!httpErrorCode?.result?.isError) {
  console.error("MCP HTTP error must stay isError:", stdout);
  process.exit(1);
}
const httpErrorText = httpErrorCode.result.content?.[0]?.text ?? "";
for (const fragment of ["访问被拒绝", "code=FORBIDDEN", "status=403"]) {
  if (!httpErrorText.includes(fragment)) {
    console.error(`MCP HTTP error lost "${fragment}":`, httpErrorText);
    process.exit(1);
  }
}
// 待审状态必须经由桥接真的打到 GET /pending，且 id 原样透传（否则 Agent 查不到自己那条写入）。
if (!pendingStatus?.result?.content?.[0]?.text?.includes('"id": "pw-1"')) {
  console.error("MCP get_pending_status did not reach GET /pending with the id:", stdout);
  process.exit(1);
}

console.log(`MCP OK — ${list.result.tools.length} tools:`);
console.log(list.result.tools.map((tool) => `  - ${tool.name}`).join("\n"));
