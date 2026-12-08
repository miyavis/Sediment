import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 仓库根按脚本自身位置解析：在仓库外调用也能读到同一份 CHANGELOG。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const version = (process.argv[2] ?? "").replace(/^v/, "");
const markdown = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
const sections = markdown.split(/^## /m).slice(1);
const target = version ? sections.find((s) => s.startsWith(`[${version}]`)) : sections[0];
if (!target) {
  console.error(`找不到版本 ${version} 的变更记录`);
  process.exit(1);
}
console.log(`## ${target.trim()}`);
