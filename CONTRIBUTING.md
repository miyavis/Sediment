# Contributing to Sediment

Sediment is a local-first audit layer for Agent writes. Small, focused changes are easiest to review; for anything larger than a bug fix, open a feature request or a Discussion first so the scope is agreed before you spend time.

> 中文：提交前请先跑 `npm run check`。涉及审批、路径门禁、令牌或快照的改动请附回归测试。使用问题走 Discussions，缺陷与建议走 issue 模板，安全漏洞请按 [SECURITY.md](./SECURITY.md) 私密报告。

## Where to ask

- Usage questions: [Discussions → Q&A](https://github.com/miyavis/Sediment/discussions/categories/q-a)
- Bugs and feature requests: [issue templates](https://github.com/miyavis/Sediment/issues/new/choose)
- Security: [SECURITY.md](./SECURITY.md); do not open a public issue.

## Setup

Requirements:

- Node 20.20.2, the version pinned in `volta` in `package.json`. CI also runs Node 22.
- npm and Git.
- Obsidian 1.8.7+ only if you want to run the plugin manually.

```sh
npm install
npm run build
npm test
```

- `npm run build` syncs version/changelog/bridge files, type-checks, bundles `main.js`, and packages `dist/sediment/`.
- `npm test` runs the i18n lint, unit suites, and the MCP smoke test.
- `npm run check` runs the full gate: build, ESLint, Stylelint, test type-check, unit/MCP tests, and release verification. Run this before opening a pull request.
- `npm run dev` rebuilds on change while you work.

To try a build in Obsidian, copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/sediment/`, then enable **Sediment** in Obsidian's community plugin settings.

## Project map

```text
src/                 plugin entry, data, agent, timeline, UI
tests/suites/        unit suites and shared helpers
examples/            agent setup snippets, threat model, demo data
scripts/             build sync, tests, release verification
mcp-server/          MCP stdio bridge
.github/workflows/   CI and release
```

## Rules

- **No new runtime dependencies.** The plugin ships with zero runtime dependencies. Dev dependencies are fine when they carry their weight.
- **Pure functions first.** Put logic that can be tested without Obsidian or the DOM into a pure module (for example `src/ui/settings-pure.ts`, `src/data/store-sanitize.ts`, or the existing `insights-*` / `agent-*` modules). UI modules should mostly orchestrate.
- **User-facing text goes through i18n.** Use `t()` / `tf()` and add English to `src/i18n/dict-en.ts`. Run `node scripts/lint-i18n.mjs` after changing strings.
- **Approval, path gates, tokens, and snapshots need tests.** Include the failure case, not only the happy path. A change here without a regression test will be sent back.
- **Desktop-only is intentional.** Client setup, snapshots, and uninstall use Node's filesystem. Do not add mobile code paths without discussing the trade-off first.
- **No telemetry, cloud upload, self-update, or advertising.**
- **Keep diffs focused.** Do not reformat or refactor unrelated code in the same pull request.

## Tests

- Add behavior tests under `tests/suites/`; follow the existing suite style.
- `npm run test:typecheck` type-checks the tests; `npm run test:unit` runs them.
- `npm run test:release` verifies the version, changelog, and release artifacts when those files change.
- `npm run audit:prod` checks production dependencies only.

## Pull requests

1. Create a branch and make one focused change.
2. Add or update tests.
3. Run `npm run check`.
4. Open the pull request and fill in the template.
5. Link the issue or Discussion it resolves.

Use a clear imperative commit summary. Conventional prefixes (`fix:`, `feat:`, `docs:`) are welcome but not required.

## Release (maintainers)

`version` in `package.json` is the single source of truth. `scripts/version-bump.mjs` syncs it to the lockfile, `manifest.json`, `versions.json`, the MCP `serverInfo`, and both README badges.

```sh
npm run release:prepare -- x.y.z   # finalize [Unreleased] and bump package.json
npm run build                      # sync manifest/versions and build assets
git add package.json package-lock.json manifest.json versions.json mcp-server/index.mjs README.md README.zh-CN.md CHANGELOG.md
git commit -m "release: x.y.z"
git tag x.y.z
git push origin main --tags
```

The release workflow runs on the numeric tag, rebuilds, tests, and attaches `main.js`, `manifest.json`, and `styles.css`. The Community directory requires the release tag to match `manifest.json` exactly, so no `v` prefix.
