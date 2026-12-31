# Sediment

[English](README.md) | [Chinese](README.zh-CN.md)

[![Obsidian](https://img.shields.io/badge/Obsidian-v1.8.7%2B-blue.svg)](https://obsidian.md)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v2.1.0-blue.svg)](https://github.com/miyavis/Sediment/releases)

> **Local, controllable AI write auditing for your knowledge vault.**
> Review writes submitted through Sediment. Other programs with direct file access can bypass this workflow.

[2.0.0 release notes](CHANGELOG.md#english) · [Chinese release notes](CHANGELOG.md)

## 2.0 Profiles

The dashboard opens in the Audit center. Choose **Extensions** or plugin settings to switch profiles. Simple is the default for new vaults. Enhanced enables memos, work logs, tasks, Agent tasks, stats, insights and semantic search. Custom also offers yearly views, focus timer and artwork. Existing versioned vaults migrate to Custom with previous controls preserved. Disabling extensions retains history and pending approvals. Refresh the MCP tool list or restart the client after switching. Offline discovery and old servers may advertise the full catalog. The local API enforces the current module selection on calls.

### Audit center

Open **Audit center** from the command palette. For each task, use a fresh `changeSetId` (1–64 letters, digits, dots, underscores or hyphens) and a short `rationale` on MCP or HTTP calls for write_note, patch_note, add_memo, add_knowledge and record_work_log. For file bridge proposals, use top-level `changeSetId` and `note`. A change set always requires review. Each request still needs its own idempotency key.

Filtering shows the entire matching group. Approvals and restores run per file and can partially succeed. Review repeated paths and truncated previews individually on the dashboard. Recovery checks retained snapshots and skips new or conflicting files. The manual check compares current files against retained approvals without attributing later edits. Review folders override the optional automatic creation rule, which applies only to write_note creation. Agent memos preserve #todo as literal text to keep the approved path.

**Why Sediment**

- You let an agent write into your vault — but a chat diff vanishes on restart, doesn't record shell changes, and never tells the agent you revoked something.
- Sediment turns each write into a durable local record: frozen preview, hash-bound approval, snapshot, timestamped decision, and a searchable timeline.
- It is the audit layer underneath the agent you already use — not another chat client or search engine. No telemetry, no cloud, no shell.

![Review tab with pending writes and the change timeline](assets/agent-workshop-timeline.png)

## The problem

You let an agent write into your Obsidian vault. Then the hard questions start:

- What exactly did it change, and was it what you approved?
- If it edited a note after you reviewed the diff, can you still roll back?
- Six weeks later, can you answer *who wrote what, when, and under which decision*?

Chat diffs answer the first question for the current session. They do not survive a restart, do not record shell-level changes, and do not tell the agent that you revoked something. Sediment is built for the second and third questions.

## The audit loop

1. **Gate** — path denylist/allowlist and per-operation switches apply in every work mode.
2. **Hold** — in *Confirm before write* mode, the request is frozen: original request, `before`/`after` preview, and a SHA-256 hash of `before`. Nothing lands yet.
3. **Verify** — at approval, the target is re-read. If it was modified or created in the meantime, approval is refused (`CONTENT_CHANGED`). This closes the "approve A, write B" race.
4. **Decide** — accept (replay through the same guarded write path) or reject (discard the pending request without writing, and record a `rejected` decision; the call row is removed, the decision stays in the audit chain).
5. **Record** — a snapshot, a timestamped review decision, and a timeline event persist locally. Bridge submissions also write `decisions/<id>.json` for the agent to poll.

The result is a chain you can inspect: **MCP call → pending write → approval → snapshot → change timeline**.

![Pending write diff before approval](assets/pending-write-diff.png)

## Why not the alternatives

| Tool | What it does | Write governance |
| --- | --- | --- |
| Copilot for Obsidian | Agent container, chat, autocomplete | Permission tiers and a session diff — its own docs call it a *review aid, not a complete audit*: shell changes are not recorded, revoke is not sent to the agent, diff is lost on restart |
| MCP bridges (mcp-obsidian, local-rest-api) | Vault access over MCP/HTTP | Auth and optimistic locking, but no approval queue, diff, rollback, or provenance |
| Smart Connections / Tracker / Heatmap Calendar | Semantic search and statistics | Read-only; no write path |
| Notion AI / Capacities | Cloud AI knowledge work | Approval previews exist, but no local model and no vault-level audit trail |

Sediment does not try to be a chat client or a search engine. It is the **write-audit layer** underneath whichever agent you already use.

## What you get

- **Pending writes with a real diff** — preview, accept, or reject; changes to existing notes keep a snapshot and can be rolled back, while newly created notes have no prior version to restore and are only marked reviewed.
- **Change timeline** — one searchable stream of calls, pending writes, decisions and snapshots, filterable by agent and path.
- **Audit export** — JSON or CSV bundle with paths replaced by short hashes by default; opt in to full paths when needed.
- **15 MCP tools** — context, search, notes, memos, capture, tasks, change review, and audit queries (`get_change_timeline`, `get_pending_status`).
- **Per-client call status** — cumulative, 24 h and 7 d counts, last call and tool, live badge when active.

![Today view: quick capture, daily stats, agent activity and first-use tips](assets/today-view.png)

Supporting views are optional extensions to the audit layer, explaining and feeding the audit story: writing statistics, heatmaps, contribution trends, knowledge strata, quick memos, weekly reviews, task scanning and health checks. The dashboard opens on the Review tab; these views do not change the write-audit boundaries. Focus-time tracking lives in Knowledge Strata as the data source for the human-vs-AI stratification; it is on by default and can be disabled in settings. Poster export, art-style switching and other experimental features are off by default and tucked under All settings → Appearance & experiments.

> If Sediment is useful, star the repo and tell us what to improve in [Discussions](https://github.com/miyavis/Sediment/discussions). Found a bug? Use the [issue templates](https://github.com/miyavis/Sediment/issues/new/choose).

## Quick start

1. **Install** — Obsidian Community plugins: search "Sediment" and install directly. BRAT: add `miyavis/Sediment` as a beta plugin to try pre-release builds. Manual: copy `main.js`, `manifest.json` and `styles.css` from [Releases](https://github.com/miyavis/Sediment/releases) into `<vault>/.obsidian/plugins/sediment/`.
2. **Set the work mode to Confirm before write** in settings and keep "Snapshot before changes" on so edits to existing notes have a rollback point. Enable "Allow overwrite" explicitly only when agents need to replace existing notes — it is off by default and switching work modes leaves it unchanged. Settings default to *Simple* mode showing only the audit essentials; switch to *All settings* for appearance & experiments, weights and search enhancement.
3. **Connect an agent** — enable the local Agent API, keep the generated token, then use "Configure agent clients" or copy a snippet from [`examples/`](./examples/).
4. **Make a write** — the agent gets `pending: true`; you review it on the Review tab; the result appears in the change timeline.

**One-click client setup supports 14 clients**: OpenCode, Qoder (+ CN), Claude Desktop, Claude Code, Cursor, Cline (CLI + VS Code), Gemini CLI, Windsurf (+ Next), OpenAI Codex (TOML), Hermes Agent (YAML), and VS Code / Copilot. Detected clients are listed first; supported-but-not-installed clients are shown in a collapsed section so you always see the full support range.

## Security, in brief

- The local API listens on `127.0.0.1` only, requires a Bearer token, and ignores `?token=`.
- `.obsidian/` and `.git/` are always blocked; blocked folders and tags cannot be read, written, or searched.
- The plugin never executes shell commands. Normal vault I/O and async snapshot recovery use the Obsidian API. Scoped native access remains for synchronous rollback inside `vault.process`, the bundled bridge, explicitly supported MCP client config, and real-path/file-identity checks. Client paths are allowlisted; native snapshot/bridge paths reject linked directories and non-regular files. Uninstall removes only the owned bridge and an empty directory. This is a code-level boundary, not an OS sandbox; static scanners may still report Node filesystem access.
- Vault enumeration supports local statistics/search under the existing Agent permission gates; clipboard actions only write explicitly selected content.
- No telemetry, cloud upload, self-update, or advertising.
- An agent with direct filesystem access outside Sediment can still edit notes — this is a workflow aid, not a sandbox. See [`examples/SECURE-AGENT-SETUP.md`](./examples/SECURE-AGENT-SETUP.md) for the full threat model and recommended settings.
- Report vulnerabilities privately via [SECURITY.md](./SECURITY.md); do not open a public issue.

## Agent integration

```text
Claude Code / OpenCode / Qoder / Cursor / Claude Desktop
        │ MCP stdio
        ▼
mcp-server/index.mjs
        │ HTTP + Bearer token
        ▼
127.0.0.1:27123
```

Public MCP surface (15 task-oriented tools, `AGENT_API_VERSION = 1`; read-only additions do not change it):

- Context: `get_daily_context`, `get_active_context`
- Search and read: `search_notes`, `list_notes`, `read_note`
- Write: `write_note`, `patch_note`
- Capture: `add_memo`, `add_knowledge`, `record_work_log`
- Tasks: `manage_tasks`
- Changes: `manage_changes`
- Audit: `get_change_timeline`, `get_pending_status`
- Read-only workspace state: `get_workspace_state`

See [`examples/SECURE-AGENT-SETUP.md`](./examples/SECURE-AGENT-SETUP.md), the Claude Code skill in `examples/claude-code/`, and the OpenCode / Cursor snippets in `examples/`. **Recommended:** copy [`examples/AGENTS.md`](./examples/AGENTS.md) into your vault root as `AGENTS.md`. Coding agents (Codex, Claude Code, Cursor, …) read it automatically and will then write through MCP, wait for human approval in confirm mode, and keep tokens out of notes — instead of editing the vault with raw filesystem access.

### File bridge (non-MCP agents, experimental)

Off by default. When enabled, `proposals/` and `decisions/` appear under `.obsidian/plugins/sediment/bridge/`. Any agent that can write files may submit a proposal; it enters the pending queue and is applied only after you accept. Files are capped at 256 KB; only `write_note`, `patch_note` and `add_knowledge` are supported. Existing decisions are never overwritten — resend with a new id.

## Data and recovery

- Main data: `.obsidian/plugins/sediment/data.json`; backups and audit exports are local.
- Default folders live under `Sediment/` in the vault: `daily`, `reviews`, `agent-logs`, `knowledge`, `backups`, `archives` (audit archives, monthly JSONL).
- "Migrate legacy folders" in settings moves old defaults file by file, preserving Obsidian links.
- Unknown data versions or malformed data pause writes and keep a recovery copy.
- Uninstalling the plugin does not delete normal folders, daily notes, or backups.

When reporting issues, do not include tokens, private note contents, or a full `data.json`.

## Development

```sh
npm install
npm run build
npm test
npm run test:typecheck
npm run lint:eslint
npm run lint:stylelint
npm run test:release
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, tests, and pull request expectations.

- `npm run build` — sync versions/changelog/bridge, type-check, bundle `main.js`, package `dist/sediment/`
- `npm test` — i18n lint, unit suites, MCP smoke test
- `npm run test:release` — verify version, changelog, and release artifacts
- `npm run check` — run all lint/type/test/release checks in one pass
- `npm run audit:prod` — audit production dependencies only (dev toolchain advisories do not ship)

**One version source**: `version` in `package.json`. `scripts/version-bump.mjs` syncs it to the lockfile, manifest, `versions.json`, MCP `serverInfo`, and both README badges. Generated files use LF so Windows and Linux builds are byte-identical.

```text
src/                 plugin entry, data, agent, timeline, UI
tests/suites/        unit suites + shared helpers
examples/            agent setup snippets, threat model, demo data
scripts/             build sync, tests, release verification
mcp-server/          MCP stdio bridge
.github/workflows/   CI and release
```

## Agent tasks (2.0.2)

See the [Agent task protocol](docs/AGENT_TASK_PROTOCOL.md) for revision/lease fencing, status, submit and manual acceptance, recovery and optional external SDK integration. Task isolation is scoped to one running plugin and explicitly task-bound writes; ordinary note access remains subject to existing permissions. Real desktop and external model recovery are not yet verified.

## Knowledge templates (2.1.0)

Use `add_knowledge` with an optional built-in or vault-local custom Markdown template. Categories remain independent of note structure. The same access, audit and frozen-preview checks apply; an accepted write is not factual endorsement. See [Knowledge templates](docs/KNOWLEDGE_TEMPLATES.md).

## Known limitations

- Desktop-only (`isDesktopOnly`): client setup, snapshots, and uninstall use Node's filesystem.
- Semantic search defaults to local TF-IDF; optional Ollama embeddings are loopback-only with automatic fallback.
- The timeline is bounded by retained tool calls (500) and snapshots (200) by default, both adjustable in settings, while approval decisions are fixed at 500; records pushed out are auto-archived into the vault as JSONL first, and you can still export regularly for a permanent record.
- Approval hardening is a workflow aid, not a cryptographic guarantee. Keep the vault in a trusted environment.

## Changelog and license

See [CHANGELOG.md](./CHANGELOG.md). Release notes are on the [Releases](https://github.com/miyavis/Sediment/releases) page.

MIT © miyavis &lt;miyavis521@gmail.com&gt;

Release automation: finalize the numeric version in CHANGELOG and package/manifest, run the checks, then push `main`. The release workflow verifies and attests artifacts before creating a new tag and publishing the release. A previously tagged version is skipped; use the manual release workflow with its existing numeric tag to recover a missing release.
