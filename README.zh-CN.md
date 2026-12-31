# Sediment

[English](README.md) | 简体中文

[![Obsidian](https://img.shields.io/badge/Obsidian-v1.8.7%2B-blue.svg)](https://obsidian.md)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-v2.1.0-blue.svg)](https://github.com/miyavis/Sediment/releases)

> **本地可控的 AI 写入审计层 —— 让 Agent 写进你知识库的每一笔都可审批、可追溯；对已有笔记的修改可回滚。**

**保护范围**：审批仅覆盖通过 Sediment API、MCP 或文件桥提交的请求。直接写文件的终端、其他插件和同步工具不受此门禁控制。Agent 速记中的 `#todo` 按普通文字写入已审核的路径，避免重定向到其他日期。

[2.0.0 完整更新记录](CHANGELOG.md) · [English release notes](CHANGELOG.md#english)

## 2.0 使用模式

打开看板默认进入「审计中心」。在导航栏的「扩展模块」或插件设置中切换模式。

| 模式 | 行为 |
|---|---|
| 精简 | 保留审计、快照、恢复、接入和基础笔记工具。新库默认使用。 |
| 增强 | 另外启用速记、工作日志、待办、Agent 任务、写作统计、知识地层和语义检索。 |
| 自定义 | 独立选择 10 个模块，自动处理依赖。可在增强基础上开启年度画像、番茄钟和装饰。 |

已有版本记录的库首次升级时采用自定义模式，保留原有入口和细项设置。选择精简或增强不会清空自定义组合。单独调整模块时，会以当前模式为基础切换到自定义，联动修改依赖前会提示确认。关闭模块不删除历史数据。已挂起提案仍允许在审计中心处理。刷新 MCP 工具列表，必要时重启客户端。客户端离线或连接旧服务时可能显示完整工具清单，实际调用由在线服务检查。

### 审计流程

在命令面板搜索「审计中心」。默认保留原有权限。可在 Agent 权限设置里指定始终审批的目录、仅允许自动新建的目录，或要求覆盖与恢复始终审批。强制审批优先，自动放行仅适用于确认模式下的 `write_note` 新建。风险标签是启发式提示，不会自动授权。

同一 Agent 每个任务使用一个新的 `changeSetId`（1–64 位英文字母、数字、点、下划线或连字符，每条请求单独使用幂等键）。MCP 和 HTTP 的 write_note、patch_note、add_memo、add_knowledge、record_work_log 支持附带 `rationale`。文件桥在提案顶层使用 `changeSetId` 和 `note`。原因由 Agent 提供，未经核实。

例如，连续两次调用 MCP 的 `write_note`，每次传入一组参数：

```json
{"path":"Inbox/总结.md","action":"create","content":"本周总结","changeSetId":"weekly-20261223","rationale":"整理本周会议记录"}
```

```json
{"path":"Inbox/索引.md","action":"append","content":"[[总结]]","changeSetId":"weekly-20261223","rationale":"补充索引"}
```

待审页以 Agent 名称和任务编号分组。筛选会显示整个匹配组。批量操作逐项执行，允许部分成功。重复路径、截断和失效项请在待审写入中选择「逐条审批」处理。历史版本只使用仍保留的审批记录和快照，恢复到组内每个文件最早保留的修改前状态。新建文件不删除。检查后续修改是手动比较最近已审批版本，无法判断修改来源。

**为什么是 Sediment**

- 你让 Agent 往库里写东西，但聊天式 diff 重启即丢、不记录 shell 改动、驳回也不会回告 Agent。
- Sediment 把每次写入变成持久的本地记录：冻结预览、哈希绑定的审批、快照、带时间戳的决定，以及可检索的时间线。
- 它是你现有 Agent 之下的审计层，不是又一个聊天客户端或搜索引擎。无遥测、不上云、不执行 shell。

![审核页：待审写入与变更时间线](assets/agent-workshop-timeline.png)

## 它解决什么问题

你让 Agent 往 Obsidian 库里写东西，然后难题才开始：

- 它到底改了什么？和你批准的是不是一回事？
- 如果它在你审完 diff 之后又改了同一篇笔记，还能回滚吗？
- 六周之后，你能回答「谁、什么时候、依据哪次决定、写了什么」吗？

聊天式 diff 只能回答当前会话的第一个问题。它重启即丢、不记录 shell 级改动、驳回也不会回告 Agent。Sediment 是为第二、第三个问题而造的。

## 审计闭环

1. **门禁** —— 目录黑名单/白名单与按操作开关，在所有工作模式下都是硬限制。
2. **挂起** —— 「确认后写入」档冻结请求：原请求、`before`/`after` 预览、`before` 的 SHA-256 哈希；此时未落盘。
3. **复验** —— 采纳时重读目标；若期间被修改或抢先创建，拒绝采纳（`CONTENT_CHANGED`），堵住「批准 A、落盘 B」的竞态。
4. **决定** —— 采纳（走同一套受门禁保护的落盘函数）或驳回（丢弃挂起请求、不落盘，并记录一条 `rejected` 决定；调用行移除，决定保留在审计链中）。
5. **留痕** —— 快照、带时间戳的审批决定、时间线事件全部存于本地；文件桥提案还会写 `decisions/<id>.json` 供 Agent 轮询。

于是形成一条可检查的链：**MCP 调用 → 待审写入 → 审批 → 快照 → 变更时间线**。

![采纳前的待审写入 diff](assets/pending-write-diff.png)

## 为什么不是这些替代品

| 工具 | 做什么 | 写入治理 |
| --- | --- | --- |
| Copilot for Obsidian | Agent 容器、聊天、补全 | 有权限档与会话内 diff，但官方自承只是「review aid，不是完整审计」：shell 改动不记录、驳回不回告 Agent、重启丢 diff |
| MCP 桥（mcp-obsidian / local-rest-api） | 通过 MCP/HTTP 访问库 | 有鉴权与乐观锁，但没有审批队列、diff、回滚或来源登记 |
| Smart Connections / Tracker / 热力图日历 | 语义检索与统计 | 只读，没有写入链路 |
| Notion AI / Capacities | 云端 AI 知识管理 | 有审批预览，但没有本地模型，也没有库级审计链 |

Sediment 不打算做聊天客户端或搜索引擎。它是你现有 Agent 之下的**写入审计层**。

## 你会得到什么

- **带真实 diff 的待审写入** —— 预览、采纳或驳回；修改已有笔记时保存快照、可回退，新建类写入没有旧版本，仅可审查结案
- **变更时间线** —— 调用、挂起、决定、快照合并成一条可检索事件流，按 Agent 与路径过滤
- **审计包导出** —— JSON / CSV，路径默认以短哈希代替，需要时再显式开启完整路径
- **15 个 MCP 工具** —— 上下文、检索、笔记、速记、沉淀、任务、写入审查，以及审计查询（`get_change_timeline`、`get_pending_status`）
- **按客户端调用状态** —— 累计、近 24 小时、近 7 天、最近调用与工具；5 分钟内有调用显示活跃徽章

![今日视图：快速速记、每日统计、Agent 动态与首次使用提示](assets/today-view.png)

配套视图是审计层的可选扩展，用于解释和喂养审计链路：写作统计、热力图、贡献趋势、知识地层、速记、周复盘、待办与健康度。默认看板落在「审核」页签；这些视图不改变写入审计的边界。专注时长采集放在「知识地层」页，作为「人写 vs AI 写」分层的人类时间数据源，默认开启、可在设置关闭。海报导出与多画风等实验性功能默认关闭，收在「全部设置 → 外观与实验」中。

> 如果 Sediment 对你有用，欢迎给仓库点个 Star，并在 [Discussions](https://github.com/miyavis/Sediment/discussions) 告诉我们下一步该改什么。遇到问题请用 [issue 模板](https://github.com/miyavis/Sediment/issues/new/choose)。

## 快速开始

1. **安装** —— Obsidian 社区插件市场：搜索「Sediment」直接安装。BRAT：把 `miyavis/Sediment` 加为 beta 插件可提前体验预发布版本。手动：从 [Releases](https://github.com/miyavis/Sediment/releases) 下载 `main.js`、`manifest.json`、`styles.css` 放入 `<vault>/.obsidian/plugins/sediment/`。
2. **工作模式设为「确认后写入」**，并保持「修改前快照」开启，让修改已有笔记时有回退点。需要全量覆盖已有笔记时再显式开启「允许全量覆盖」——它默认关闭，切换工作模式不会改动它。设置页默认是「简洁」模式，只显示审计核心项；切到「全部设置」可查看外观与实验、统计权重和检索增强。
3. **接入 Agent** —— 启用本地 Agent API，保留生成的令牌，然后用「一键配置智能体客户端」或复制 [`examples/`](./examples/) 中的片段。
4. **发起一次写入** —— Agent 得到 `pending: true`；你在看板「审核」页审查；结果出现在变更时间线。

**一键配置支持 14 种客户端**：OpenCode、Qoder（含 CN）、Claude Desktop、Claude Code、Cursor、Cline（CLI + VS Code）、Gemini CLI、Windsurf（含 Next）、OpenAI Codex（TOML）、Hermes Agent（YAML）、VS Code / Copilot。已检测到的优先显示；支持但未安装的客户端收在折叠区，始终能看到完整支持范围。

## 安全，简要版

- 本地 API 只监听 `127.0.0.1`，需 Bearer 令牌，`?token=` 无效
- `.obsidian/` 与 `.git/` 始终拦截；黑名单目录/标签不可读、不可写、不可搜索
- 插件不执行 shell；普通库内读写及异步快照恢复优先使用 Obsidian API。原子 `vault.process` 回调内的同步回滚快照、自带桥接、受支持的明确 MCP 客户端配置及真实路径/文件身份检查保留受限原生访问。客户端路径按白名单匹配；快照与桥接拒绝链接目录和非普通文件；卸载只删除自有桥接及空目录。这是代码级边界，不是操作系统沙箱，静态扫描仍可能提示 Node 文件系统访问。
- 全库枚举用于本地统计和搜索，Agent 权限闸门保持不变；剪贴板只写入用户主动选择复制的内容。
- 无遥测、云端上传、自更新、广告
- 有库外文件系统权限的 Agent 仍可直接改笔记——这是工作流辅助，不是沙箱。完整威胁模型与建议设置见 [`examples/SECURE-AGENT-SETUP.md`](./examples/SECURE-AGENT-SETUP.md)
- 安全漏洞请按 [SECURITY.md](./SECURITY.md) 私密报告，不要开公开 issue

## Agent 接入

```text
Claude Code / OpenCode / Qoder / Cursor / Claude Desktop
        │ MCP stdio
        ▼
mcp-server/index.mjs
        │ HTTP + Bearer 令牌
        ▼
127.0.0.1:27123
```

公开 MCP 接口共 15 个任务型工具（`AGENT_API_VERSION = 1`；只读新增不改变它）：

- 上下文：`get_daily_context`、`get_active_context`
- 检索与读取：`search_notes`、`list_notes`、`read_note`
- 写入：`write_note`、`patch_note`
- 沉淀：`add_memo`、`add_knowledge`、`record_work_log`
- 任务：`manage_tasks`
- 变更：`manage_changes`
- 审计：`get_change_timeline`、`get_pending_status`
- 只读工作区状态：`get_workspace_state`

参见 [`examples/SECURE-AGENT-SETUP.md`](./examples/SECURE-AGENT-SETUP.md)、`examples/claude-code/` 的 skill，以及 `examples/` 下的 OpenCode / Cursor 片段。**建议**：把 [`examples/AGENTS.md`](./examples/AGENTS.md) 复制成库根目录的 `AGENTS.md`。编码 Agent（Codex、Claude Code、Cursor 等）会自动读取，从而一律走 MCP 写入、confirm 档等待人工审批、不把令牌写进笔记，而不是用文件系统直接改库。

### 文件桥（非 MCP Agent，实验性）

默认关闭。启用后 `.obsidian/plugins/sediment/bridge/` 下出现 `proposals/` 与 `decisions/`。任何能写文件的 Agent 都可提交提案；提案只进入待审队列，必须你采纳后落盘。单文件上限 256 KB，仅支持 `write_note`、`patch_note`、`add_knowledge`。已有决定不会被覆盖，重发请换新 id。

## 数据与恢复

- 主数据：`.obsidian/plugins/sediment/data.json`；备份与审计导出均为本地
- 默认目录位于库内 `Sediment/` 下：`daily`、`reviews`、`agent-logs`、`knowledge`、`backups`、`archives`（审计归档，按月 JSONL）
- 「旧版目录迁移」会逐文件移动并保留 Obsidian 链接
- 未知数据版本或结构损坏：暂停写入并保留恢复副本
- 卸载插件不会删除普通目录、日记或备份

反馈问题时请不要附上令牌、私密笔记内容或完整 `data.json`。

## 开发

```sh
npm install
npm run build
npm test
npm run test:typecheck
npm run lint:eslint
npm run lint:stylelint
npm run test:release
```

开发环境、测试与 PR 约定见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

- `npm run build`：同步版本 / CHANGELOG / 桥接、类型检查、打包 `main.js` 与 `dist/sediment/`
- `npm test`：i18n lint + 单测分套 + MCP 冒烟
- `npm run test:release`：校验版本、CHANGELOG 与发布产物
- `npm run check`：一条命令跑完全部 lint / 类型 / 测试 / 发布校验
- `npm run audit:prod`：只扫生产依赖（开发工具链的漏洞不会进入发布产物）

**版本唯一源** 是 `package.json`；`scripts/version-bump.mjs` 同步到 lockfile、manifest、`versions.json`、MCP `serverInfo` 与两份 README 徽章。生成文件统一 LF，Windows / Linux 构建字节一致。

```text
src/                 插件入口、数据、Agent、时间线、UI
tests/suites/        单测分套 + 共享 helpers
examples/            Agent 配置示例、威胁模型、演示数据
scripts/             构建同步、测试与发布校验
mcp-server/          MCP stdio 桥接
.github/workflows/   CI 与发布
```

## Agent 任务协议（2.0.2）

新增任务生命周期、版本与租约、结果摘要验收和任务绑定审批。调用方式与恢复限制见 [Agent 任务协议](docs/AGENT_TASK_PROTOCOL.md)。任务隔离限于单个运行中插件实例及明确绑定任务的写入；普通笔记操作继续遵循现有权限。真实桌面及外部模型恢复尚未验证。

## 知识场景模板（2.1.0）

`add_knowledge` 可选概念卡片、技术研究、操作指南、决策记录、项目记录或库内自定义 Markdown 模板。分类与模板分离，仍按原有权限、审计与冻结预览审批；采纳写入不等于确认事实。详见 [知识场景模板](docs/KNOWLEDGE_TEMPLATES.md)。

## 已知限制

- 桌面专用（`isDesktopOnly`）：客户端配置、快照与卸载依赖 Node 文件系统
- 语义检索默认本地 TF-IDF；可选本机 Ollama embedding 仅回环，失败自动回退
- 时间线受保留上限约束（调用流水默认 500 条、快照默认 200 条，可在设置调整；审批决定固定保留 500 条。被清理的记录默认先自动归档到库内 JSONL，需长期留存也可定期导出）
- 审批加固是工作流辅助，不是密码学保证；请把库放在可信环境

## 更新记录与许可

见 [CHANGELOG.md](./CHANGELOG.md)。发布说明见 [Releases](https://github.com/miyavis/Sediment/releases)。

MIT © miyavis &lt;miyavis521@gmail.com&gt;

自动发布：定稿 CHANGELOG 的数字版本并同步 package/manifest，检查通过后推送 `main`。发布流程在验证、验签后自动创建新版本标签和 Release；已有版本跳过，缺失的旧标签 Release 可通过手动工作流恢复。
