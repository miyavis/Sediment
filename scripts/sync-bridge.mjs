import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 把 MCP 桥接源码嵌入插件 bundle：Obsidian 只安装三件套，
// 一键配置时若库内缺 mcp-server/index.mjs，由 setup.ts 用这份源码落盘。
// 路径相对脚本自身解析，避免从其它目录调用时找错文件。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, "mcp-server/index.mjs");
const target = path.join(root, "src/agent/bridge-source.ts");
// 统一 LF：避免 Windows 的 CRLF 被固化进生成文件，导致 Linux CI 构建产物不一致。
const code = fs.readFileSync(source, "utf8").replace(/\r\n/g, "\n");
const output = `// 由 scripts/sync-bridge.mjs 从 mcp-server/index.mjs 自动生成，请勿手动修改。
export const BRIDGE_SOURCE = ${JSON.stringify(code)};
`;
fs.writeFileSync(target, output, "utf8");
console.log(`synced ${source} -> ${target} (${code.length} chars)`);