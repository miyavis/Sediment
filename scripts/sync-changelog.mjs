import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 路径相对脚本自身解析，避免从其它目录调用时找错文件。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, "CHANGELOG.md");
const target = path.join(root, "src/changelog.ts");
// 统一 LF：避免 Windows 的 CRLF 被固化进生成文件，导致 Linux CI 构建产物不一致。
const markdown = fs.readFileSync(source, "utf8").replace(/\r\n/g, "\n");
const output = `// 由 scripts/sync-changelog.mjs 从 CHANGELOG.md 自动生成，请勿手动修改。
export const CHANGELOG = ${JSON.stringify(markdown)};
`;
fs.writeFileSync(target, output, "utf8");
console.log(`synced ${source} -> ${target} (${markdown.length} chars)`);
