/**
 * 发版时定稿 CHANGELOG 段落的纯函数，供 release-prepare 与单测共用。
 *
 * 缺少 [Unreleased] 时直接报错：不自动插入空段——
 * verify-release 要求版本段落有实质条目，插空段只会让发布被自家校验拦下，错误延后且难定位。
 */
export function finalizeChangelog(changelog, version, today = new Date().toISOString().slice(0, 10)) {
  const marker = `## [${version}]`;
  if (changelog.includes(marker)) {
    return { changelog, changed: false };
  }
  if (!/^## \[Unreleased\]$/m.test(changelog)) {
    throw new Error(
      `CHANGELOG.md 缺少 [Unreleased] 段落：请先记录 ${version} 的变更再发版（不会自动生成空段）`
    );
  }
  const updated = changelog.replace(/^## \[Unreleased\]$/m, `${marker} - ${today}`);
  return { changelog: updated, changed: true };
}
