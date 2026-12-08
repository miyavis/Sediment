import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 仓库根按脚本自身位置解析：CI 或本地在仓库外调用也能校验同一份产物。
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 社区目录要求 Release 标签与 manifest 版本完全一致：必须纯 x.y.z，禁止 v 前缀。
const tag = (process.argv[2] ?? "").trim();
if (tag && !/^\d+\.\d+\.\d+$/.test(tag)) {
  console.error(`非法发布标签：${tag}（只允许 x.y.z，不能带 v 前缀——社区目录无法匹配带 v 的版本）`);
  process.exit(1);
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const bridge = fs.readFileSync(path.join(root, "mcp-server", "index.mjs"), "utf8");

// 桥接脚本必须与源码里的 BRIDGE_SOURCE 逐字节一致：手工改过 dist 或 mcp-server 的副本不能混进发布。
// sync-bridge 生成时统一了 LF，Windows 检出可能是 CRLF，比对前同样归一化。
const bridgeSourceTs = fs.readFileSync(path.join(root, "src", "agent", "bridge-source.ts"), "utf8");
const bridgeLiteral = bridgeSourceTs.match(/export const BRIDGE_SOURCE = ("(?:[^"\\]|\\.)*");/s)?.[1];
if (!bridgeLiteral) {
  console.error("无法从 src/agent/bridge-source.ts 解析 BRIDGE_SOURCE");
  process.exit(1);
}
if (JSON.parse(bridgeLiteral) !== bridge.replace(/\r\n/g, "\n")) {
  console.error("mcp-server/index.mjs 与源码 BRIDGE_SOURCE 不一致（请运行 npm run sync-bridge 重新生成）");
  process.exit(1);
}

const versions = [pkg.version, manifest.version];
if (new Set(versions).size !== 1) {
  console.error(`版本不一致：package.json=${pkg.version}，manifest.json=${manifest.version}`);
  process.exit(1);
}
if (tag && tag !== manifest.version) {
  console.error(`标签版本 ${tag} 与 manifest 版本 ${manifest.version} 不一致`);
  process.exit(1);
}
if (!bridge.includes(`version: "${manifest.version}"`)) {
  console.error("MCP bridge serverInfo 版本与 manifest 不一致");
  process.exit(1);
}

for (const file of ["main.js", "manifest.json", "styles.css", "mcp-server/index.mjs"]) {
  if (!fs.existsSync(path.join(root, file)) || fs.statSync(path.join(root, file)).size === 0) {
    console.error(`发布文件缺失或为空：${file}`);
    process.exit(1);
  }
}

const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
const marker = `## [${manifest.version}]`;
const start = changelog.indexOf(marker);
if (start < 0) {
  console.error(`CHANGELOG 缺少版本 ${manifest.version}`);
  process.exit(1);
}
// 只认当前版本段落，避免同版本号出现在历史引用中；段落内至少有实质条目，
// 只有标题/日期会生成空 Release Notes。
const rest = changelog.slice(start + marker.length);
const nextSection = rest.indexOf("\n## [");
const section = nextSection >= 0 ? rest.slice(0, nextSection) : rest;
const entries = section
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !/^#{1,6}\s/.test(line) && !/^-?\s*\d{4}-\d{2}-\d{2}\s*$/.test(line));
if (entries.length === 0) {
  console.error(`CHANGELOG 版本 ${manifest.version} 段落为空，Release Notes 会为空`);
  process.exit(1);
}

// README 版本徽章（shields.io 格式 version-vX.Y.Z）须与 manifest 版本一致；中英文各一份。
for (const name of ["README.md", "README.zh-CN.md"]) {
  const readme = fs.readFileSync(path.join(root, name), "utf8");
  if (!readme.includes(`version-v${manifest.version}`)) {
    console.error(`${name} 版本徽章缺少 version-v${manifest.version}（与 manifest 版本不一致）`);
    process.exit(1);
  }
}

// versions.json 须含当前版本键（Obsidian 据此匹配最低 App 版本）。
const versionsMap = JSON.parse(fs.readFileSync(path.join(root, "versions.json"), "utf8"));
if (!Object.prototype.hasOwnProperty.call(versionsMap, manifest.version)) {
  console.error(`versions.json 缺少版本键 ${manifest.version}`);
  process.exit(1);
}
if (versionsMap[manifest.version] !== manifest.minAppVersion) {
  console.error(`versions.json[${manifest.version}] 与 manifest.minAppVersion 不一致`);
  process.exit(1);
}

// package-lock 顶层与根包版本须与唯一版本源一致。
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
if (lock.version !== manifest.version || lock.packages?.[""]?.version !== manifest.version) {
  console.error("package-lock.json 版本与 manifest 不一致");
  process.exit(1);
}

// dist 产物须存在且与源一致（安装整包不能是过期副本）；MCP 桥接脚本同样逐字节比对。
for (const file of ["main.js", "manifest.json", "styles.css", "mcp-server/index.mjs"]) {
  const source = fs.readFileSync(path.join(root, file));
  const packaged = path.join(root, "dist", "sediment", file);
  if (!fs.existsSync(packaged) || !source.equals(fs.readFileSync(packaged))) {
    console.error(`dist/sediment/${file} 缺失或与源不一致`);
    process.exit(1);
  }
}

console.log(`Release ${manifest.version} verified`);
