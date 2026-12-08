import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { finalizeChangelog } from "./release-changelog.mjs";

/** 发版准备：把 CHANGELOG 的 [Unreleased] 定稿为版本号，并更新版本源 package.json。 */
// 版本必须纯数字 x.y.z：社区目录按 manifest 版本匹配 Release，带 v 的前缀会导致无法分发。
const version = (process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`非法版本：${version}（只允许 x.y.z，不能带 v 前缀。用法：npm run release:prepare -- 0.9.3）`);
  process.exit(1);
}

// 仓库根按脚本自身位置解析：在仓库外（CI 的其它工作目录、绝对路径调用）也能找到文件。
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const changelogPath = path.join(repoRoot, "CHANGELOG.md");
let changelog = readFileSync(changelogPath, "utf8");
try {
  const result = finalizeChangelog(changelog, version);
  if (result.changed) {
    changelog = result.changelog;
    writeFileSync(changelogPath, changelog, "utf8");
  } else {
    console.log(`CHANGELOG already contains ${version}, skip heading update`);
  }
} catch (error) {
  // 缺 [Unreleased] 属于内容缺失，不能自动补空段（会被 verify-release 判成空 Release Notes）。
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const pkgPath = path.join(repoRoot, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
if (pkg.version !== version) {
  pkg.version = version;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
}

console.log(`release prepared: ${version} (CHANGELOG + package.json)`);
