# 更新记录 / Changelog

[English release notes](#english) · [中文说明](README.zh-CN.md) · [English guide](README.md)

## [2.1.0] - 2026-12-31

### 中文

- 知识沉淀增加五类场景模板及库内自定义 Markdown 模板；MCP、HTTP 和文件桥沿用原有审批和权限，拒绝不符合冻结预览的写入。
- 在知识视图中按需委派明确的待验证事项，关联 Agent 任务状态及来源/产物；复用原有任务协议和人工验收，不自动勾选原笔记。
- 旧版待审批委派在来源内容或权限改变后重新核验并拒绝过期写入；来源行按当前唯一内容定位，重复、代码围栏及 YAML 示例不作为真实验证待办。
- 增强模板拒绝错误类型的元数据与危险 URI，保留普通研究文字和旧默认模板行为。模板变更及撤销读取权限不允许旧审批重放。

云端验收：523 项单元测试、15 项 MCP 烟测、8 项发布回归通过，构建、类型检查和 Lint 通过；独立专项 25/25 通过。真实 Obsidian 桌面及外部 Agent 恢复尚未实机验收。

### English

- Add five knowledge-note templates and vault-local custom Markdown templates across MCP, HTTP and the file bridge, preserving existing permissions and frozen-preview approval.
- Delegate explicit verification checklist entries from knowledge notes, display linked task states and source/result references, and keep the existing owner-acceptance flow without automatically checking off the source note.
- Revalidate legacy pending delegations against source changes and permission revocation. Resolve the actual unique checkbox rather than an outdated line; skip ambiguous entries, YAML and fenced examples.
- Reject malformed enhanced-template metadata and active URI targets without blocking ordinary research prose. Preserve the default template behavior; changed template digests and revoked read access invalidate old approvals.

Cloud verification: 523 unit tests, 15 MCP smoke checks, 8 release regression tests, build, types and lint; independent targeted review passed 25/25. Real Obsidian desktop and external Agent recovery remain unverified.

## [2.0.4] - 2026-12-25

### 中文

- 锁定插件目录内快照和桥接路径，拒绝符号链接、硬链接、非普通文件和非法文件名；新快照使用排他创建、内容路径摘要命名，仅清理已登记快照，保留孤立和用户文件。
- 快照恢复和中断事务恢复优先通过 Vault Adapter 读入；保留 `vault.process` 同步回调内的回滚快照，不牺牲原子写入可靠性。无法使用官方改名能力时保留损坏的 data.json，不改用任意原生路径。
- MCP 客户端路径严格匹配受支持清单，避免空 APPDATA 导致根目录探测；配置与备份原子写入并拒绝链接。卸载不再递归删除桥接目录。
- 文件系统权限仍由操作系统控制；原生 FS 扫描提示可能保留。剪贴板和库枚举用途不变。

已验证：498 项单元测试、15 项 MCP 烟测、8 项发布测试，构建、类型检查及 Lint 全通过。真实 Obsidian 桌面和 Windows 链接场景仍需实机验收。

### English

- Scope native snapshots and bridge paths to the vault plugin directory; reject links and non-regular files, use exclusive snapshot creation, and prune only indexed snapshots.
- Prefer the Vault adapter for asynchronous recovery, while retaining synchronous rollback inside `vault.process`; do not rename corrupted data through an arbitrary native fallback.
- Match external client config to the supported allowlist, avoid empty environment-root probes, atomically write config and backups, and remove only the bridge file and an empty directory.
- These are code-level access checks, not an OS sandbox; native FS scanning warnings may remain.

Verified: 498 unit tests, 15 MCP smoke checks, 8 release tests, build, types and lint. Real desktop Obsidian and Windows link behavior are not yet verified.

## [2.0.3] - 2026-12-25

### 中文

- 设置搜索改为显式同步分组可见性，去除 `!important` 和 `:has()` 样式；清空搜索恢复原有简洁/全部模式。
- Stylelint 增加禁止 `!important` 和 `:has()` 规则，清理未使用的导入。
- 归档读取错误使用运行时类型收窄；仅在确认文件不存在时新建归档，明确的权限等错误不得导致覆写。

已验证：493 项单元测试、15 项 MCP 烟测、8 项发布测试，构建、类型检查和 Lint 全部通过。真实 Obsidian 界面仍待实机验收。

### English

- Replace settings-search relational selectors and important overrides with explicit group visibility and scoped CSS.
- Enforce both rules in Stylelint and remove an unused import.
- Safely narrow archive read errors; only missing files permit creation, and explicit permission errors cannot trigger an overwrite.

Verified: 493 unit tests, 15 MCP smoke checks, 8 release tests, build, type checking and lint. Real Obsidian desktop UI is not yet verified.

## [2.0.2] - 2026-12-25

### 中文

- 新增独立持久 Agent 任务状态、任务版本和有限期租约；同一插件实例并发认领仅一个成功。旧标签迁移不补造负责人或验收状态。
- 结果提交与人工验收分离，绑定实际结果文件摘要；任务看板支持追加要求、纠偏、撤销租约、阻塞、取消与人工核查。
- MCP 任务支持 status/mine/submit/checkpoint；任务上下文绑定审批及笔记写入，修正后的旧批准不能重放。旧 complete_agent 需携带任务协议参数，语义改为提交待验收。
- 中断的任务转换保留待核查证据，不自动重跑；损坏记录阻止覆盖并保留恢复副本。外部运行时检查点留在执行器，插件不嵌入 Python SDK。
- 审计历史保留 1000 条普通事件和一条人工终态事件，用尽配额仍可取消或验收任务，不删旧记录。

- main 推送后，新版本通过完整回归与发布验签，再自动创建数字标签和 Release；已发布版本跳过，保留手动标签恢复。

已验证：490 项单元测试、15 项 MCP 工具烟测，以及完整构建、类型检查和 Lint。真实 Obsidian 桌面及外部模型恢复尚未验证。

### English

- Persisted Agent task state, revision and expiring leases enforce a single claimant per task within one running plugin instance. Migration does not invent historical owners or acceptance.
- Separate result submission from owner acceptance; verify artifact digests. The task board supports additional instructions, steering, lease revocation, blocking, cancellation and manual inspection.
- MCP tasks support status, mine, submit and checkpoint. Task-bound writes and approvals cannot replay after revision changes. The legacy complete_agent action now submits for acceptance and requires task protocol fields.
- Interrupted transitions remain inspectable rather than silently replaying. Corrupt ledgers block overwrites and preserve a recovery copy; external checkpoints stay with the worker, without embedding the Python SDK.
- Retain 1000 ordinary task events plus one reserved owner terminal event without pruning the existing audit trail.

- Pushing main now publishes a newer finalized version after regression and attestation checks, creating the numeric tag automatically; existing releases are skipped and manual tag recovery remains supported.

Verified: 490 unit tests, 15 MCP tool smoke checks, full build, type checking and lint. Real Obsidian desktop and external model recovery are not yet verified.

## [2.0.1] - 2026-12-24

### 修复与优化

- 统一读取路径、标签及速记/日志的权限过滤；快照失败时阻止启用快照的已有笔记写入。
- 修复进行中的幂等请求被缓存淘汰、重复键不同请求以及提交时版本冲突。
- 待审批写入在执行前持久化 applying 状态，重启后按内容哈希恢复可确认结果，无法确认的事务保留为失败，禁止盲目重放。
- 保存 HTTP 请求收据，并在审计持久化失败时返回明确错误。
- 限制大文件差异渲染行数、保留变更计数；截断提案逐项审核，批量操作核对最新预览；搜索使用有界并行读取。

### English

- Unified access checks and made enabled rollback snapshots fail closed.
- Fixed in-flight idempotency eviction, conflicting retries, and commit-time version checks.
- Persisted approval checkpoints and request receipts; recover hash-verified writes and block uncertain replays after restart.
- Bounded large diff rendering, improved batch review and accelerated text search with bounded parallel reads.

## [2.0.0] - 2026-12-23

### 中文

从 1.6.5 升级后，看板默认打开审计中心。已有版本记录的旧库首次升级时会进入自定义模式，保留原有功能入口。新库默认使用精简模式。最低支持 Obsidian 1.8.7。

#### Agent 写入与审批

- 审计中心提供待审队列、变更历史和版本恢复。可从命令面板打开，按路径、日期、Agent 或变更集检索。点击「今日采纳」只显示本地当天的采纳记录。
- 待审队列支持左右对比、统一差异、完整预览、方向键切换和多选。批量采纳或驳回前列出涉及的文件。预览截断、内容过期、覆盖和回滚等情况会提示风险。
- 同一 Agent 可用 `changeSetId` 将多个文件归入一次任务。MCP 和 HTTP 请求可附加 `rationale`，文件桥提案使用 `note`。变更集始终进入审批，每条请求仍需独立的幂等键。批量操作按文件执行，可能部分成功。
- 支持指定强制审批目录，以及要求覆盖和恢复操作审批。确认模式可为指定目录中的 `write_note` 新建操作配置例外。强制审批优先，风险标签不会授予权限。
- 可比较历史快照、检查采纳后的修改，并按变更集恢复到首次修改前。恢复会跳过冲突、缺少快照或没有旧版本的新建文件。回滚请求沿用原待审编号，可通过 `get_pending_status` 跟踪结果。
- 保护范围仅包括经 Sediment 接口提交的操作。直接改写文件的其他插件、终端和同步程序不会经过此审批流程。

#### 模式与工作空间

- 精简模式保留审计、接入及基础笔记工具。增强模式增加速记、日志、待办、Agent 任务、写作统计、知识地层和语义检索。自定义模式可分别控制十个模块，包括年度画像、番茄钟和装饰。
- 切换模式同步调整导航、命令、设置和本地 API。关闭模块保留历史数据和待审请求。请刷新 MCP 工具列表或重启客户端。离线时客户端可能仍显示完整清单。
- Agent 管理显示本地 API 状态、调用统计和各客户端最近调用。今日页分栏展示记录、待办、日志与 Agent 动态。启用装饰后，各页签保持相同的横幅高度。
- 侧栏分为速记、待办和知识，切换页签保留未提交的速记和标签。设置按基础、Agent、数据、外观和高级设置分组，弹窗统一标题与确认操作。

#### 知识导航与数据可靠性

- 侧栏按知识目录递归分组，不再混入独立工作日志目录。先统计全部匹配笔记，再分批显示，修复仅取最近 80 篇导致旧分类缺失的问题。
- 知识地层支持分类和路径筛选，按修改时间排列。打开笔记后会尝试在文件列表中定位原文件。未启用文件列表时仍可打开笔记。
- 同页复用知识分类与排序，文件、元数据或目录变更后刷新。关闭统计、番茄钟或语义增强后，相应的编辑计数、计时或增量索引随之停止或暂停。
- 修复重复追加、速记失败误报和待审期间目标日期变化的问题。Agent 速记保留 `#todo` 原文，避免额外写入其他日记。
- 月度 JSONL 归档串行写入，保存前等待归档完成。读取失败时保留记录，避免覆盖旧归档。修复速记与快照达到保留上限时可能漏存的问题，并拒绝零值保留条数。

### English

Sediment 2.0 opens in the Audit Center. Vaults upgrading from 1.6.5 with a saved version start in Custom mode to preserve existing features. New vaults start in Simple mode. Requires Obsidian 1.8.7 or later.

#### Agent writes and approvals

- Open the review queue, change history and version recovery from the dashboard or command palette. Search by path, date, agent or change set. Approved Today uses the local calendar date.
- Review changes side by side or as a unified diff. Use arrow keys to navigate, open a full preview or select multiple requests. Batch confirmations list the affected files. Risk indicators flag stale or truncated previews, overwrites and restores.
- Group related writes from one agent with `changeSetId`. Supply `rationale` over MCP or HTTP, or `note` in a file bridge proposal. Change sets always require review. Use a separate idempotency key per request. Batch operations run per file and can partially succeed.
- Require approval for selected folders, overwrites and restores. In confirmation mode, optionally allow `write_note` to create files in one designated folder. Mandatory review takes priority. Risk labels never grant permissions.
- Compare snapshots, check for edits made after approval and restore a change set to the state before its first edit. Recovery skips conflicts, missing snapshots and newly created files with no earlier version. Track a restore with its original request ID via `get_pending_status`.
- Review covers operations submitted through Sediment. Other plugins, shell commands and sync clients can write files directly outside this workflow.

#### Profiles and workspace

- Simple keeps auditing, connections and core note tools. Enhanced adds memos, logs, tasks, agent tasks, writing statistics, knowledge insights and semantic search. Custom lets you choose among ten modules, including yearly views, a focus timer and artwork.
- Profile changes update navigation, commands, settings and local API access. Disabling a module preserves its history and pending requests. Refresh the MCP tool list or restart the client after switching. Offline discovery may still show the full catalog.
- Agent Management shows local API status, usage totals and recent calls per client. Today groups notes and tasks alongside logs and agent activity. When artwork is enabled, the banner keeps the same height across tabs.
- Switch between memos, tasks and knowledge without losing unsaved memo text or tags. Settings are grouped into Basics, Agent, Data, Appearance and Advanced. Dialogs share consistent titles and confirmation controls.

#### Knowledge navigation and reliability

- The sidebar follows nested knowledge folders and excludes the separate work-log folder. Counts cover all matching notes before pagination, so older categories no longer disappear beyond the first 80 notes.
- Filter knowledge by category or path and browse by modification time. Opening a note also attempts to reveal it in File Explorer. Notes still open when File Explorer is disabled.
- Reuse category totals and sorted results within a tab. File, metadata and folder changes invalidate the cache. Disabling statistics, focus or semantic search stops edit tracking, pauses the timer or stops incremental indexing respectively.
- Fixed duplicate appends, incorrect memo success reports and date changes while requests awaited approval. Agent memos keep literal `#todo` text to avoid writing into another daily note.
- Monthly JSONL archive writes run in sequence and finish before saving. Failed reads preserve records instead of overwriting existing archives. Fixed missed saves at memo and snapshot retention limits and rejected zero retention counts.

## [1.6.5] - 2026-12-22

### 修复
- README 与界面文案对齐真实行为：驳回挂起请求不落盘但会记录 `rejected` 决定；仅修改已有笔记可回滚，新建写入没有旧版本、仅可审查结案
- 「允许全量覆盖」不再随工作模式切换被改写：默认关闭，须显式开启；切换档位只重置读取 / 新建 / 局部修改三个开关
- 导出弹窗开启审计包时 CSV 选项标签同步显示「CSV（事件流）」，格式说明不再自相矛盾
- 变更时间线头部的审批决定上限改为读取共享常量 `DECISIONS_CAP`，README 已知限制补充审批决定固定保留 500 条
- 移除 `Platform.isMobile` 死分支，与 `manifest.json` 的 `isDesktopOnly: true` 保持一致

### 改进
- 设置页新增「外观与实验」分区并收进「全部设置」：画风、海报、月相、速记漫步、专注采集、写作目标、界面密度、减少动态效果不再挤占简洁模式的审计首屏；原先被收起的工作日志目录、知识库分类、禁访标签与归档目录恢复显示
- 术语统一：审核页列表卡为「写入审查」，事件流卡为「变更时间线」；`AGENTS.md`、`examples/claude-code/SKILL.md` 与插件内引导统一改用「审核」页，并补齐 `list_notes` 与 `get_pending_status` 快速参考
- README 明确配套视图是审计层的可选扩展，实验性功能默认关闭并收在「全部设置 → 外观与实验」中
- 清理英文词典中已废弃的旧术语与旧引导词条，移除 `Change log`、`Agent Hub` 等过期翻译残留

### 测试
- 更新设置 IA、权限开关清单与术语断言，补充外观分区归属与时间线上限常量校验

### English

#### Fixes
- README and UI copy now match real behavior: rejecting a pending request writes nothing while still recording a `rejected` decision; only edits to existing notes can be rolled back — newly created notes have no prior version and can only be marked reviewed.
- "Allow overwrite" is no longer rewritten when switching work modes: it stays off by default and must be enabled explicitly; switching modes only resets the read, create and patch switches.
- The export modal's CSV option now shows "CSV (event stream)" when the audit bundle is enabled, and the format description no longer contradicts itself.
- The change-timeline header now reads the shared `DECISIONS_CAP` constant; the README limitations note that approval decisions are capped at 500.
- Removed dead `Platform.isMobile` branches to match `isDesktopOnly: true` in `manifest.json`.

#### Improved
- Settings gained an "Appearance & experiments" section kept under "All settings": art styles, poster, moon phase, memo wander, focus tracking, daily writing goal, layout density and reduced motion no longer crowd the audit-first Simple view; work-log folder, knowledge categories, denied tags and archive folder are visible again under Simple.
- Terminology cleanup: the review list card is now "Write review" and the event-stream card is "Change timeline"; `AGENTS.md`, `examples/claude-code/SKILL.md` and the in-plugin guide now consistently point to the "Review" tab and list `list_notes` and `get_pending_status` in the quick reference.
- README clarifies that supporting views are optional extensions to the audit layer, and experimental features are off by default under All settings → Appearance & experiments.
- Removed obsolete terminology and onboarding entries (`Change log`, `Agent Hub`, and the old every-write-reversible promise) from the English dictionary.

#### Tests
- Updated settings IA, permission-toggle and terminology assertions; added checks for appearance-section ownership and the timeline decision-cap constant.

## [1.6.4] - 2026-12-13

### 修复
- 修复保留上限与审计归档的竞态：在截断 data.json 前先归档，归档失败自动恢复记录，防止审计链断裂
- 修复备份名称验证不一致：`listDataBackups()` 改用统一的 `BACKUP_NAME` 正则，而非宽松的 `startsWith("data-")` 检查
- 变更时间线悬停提示显示完整路径：此前 `timelineCells()` 的悬停文字误用文件名，现与行内文件名口径一致但保留全路径可查
- 修复 CI 构建失败：`archivePruned` 改为返回 Promise 以便调用方在归档失败时恢复数据、`logWarning` 补齐定义、A4 测试改用隔离断言避免跨实例异步保存污染

### 文档
- 完善设置说明：明确 retention 上限与 `auditAutoArchive` 的关系，建议始终启用自动归档

## [1.6.3] - 2026-12-11

### 新增
- 审计保留上限产品化：调用流水、快照与速记的保留条数可在设置中调整（默认 500 / 200 / 2000）；被清理的记录默认先自动归档到库内 `Sediment/archives/`（按月 JSONL，追加不覆盖），审计链不再因保留上限而断；快照归档只记索引元数据，不含笔记正文
- 看板默认落在「审核」页签，页签顺序改为审计优先（审核 → 今日 → 知识地层）；空库引导（启用 API → 配置客户端 → 安装规则 → 首次审批）同时显示在审核页

### 改进
- 变更时间线行内精简为「动作 · 时间 · 文件名」，全路径、Agent、工具与哈希移入悬停提示；写入链组头同步精简，长路径不再撑爆行宽；时间线的动作词以纯函数为单一事实源
- 时间线头部的保留说明改为读取真实设置值，不再硬编码 500/200
- 「允许全量覆盖」默认值改为关闭：全新安装的 Agent 不能全量覆盖已有笔记，须改用 patch_note 或显式开启（切换工作模式仍会按档位覆写该开关，切换前有确认弹窗说明）
- README 截图更新为 2026-12-11 的新界面（审核页、采纳前 diff 弹窗、今日页），替换旧截图；移除旧的 today-connection-status 图与任何含死标签的图片
- 「沉淀信息」的英文标签由 “Deposition info” 改为 “Provenance”，避免与 deposition（沉淀/沉积）混淆

### English

#### New
- Audit retention is now configurable: tool-call, snapshot and memo caps are editable in settings (defaults 500 / 200 / 2000). Records pushed out are auto-archived into the vault under `Sediment/archives/` as monthly JSONL files (append-only) before removal, so the audit chain survives cleanup; snapshot archives store index metadata only.
- The dashboard now opens on the Review tab and orders tabs audit-first (Review → Today → Knowledge Strata); the first-run onboarding (enable API → configure clients → install rules → first review) also appears on the Review tab.

#### Improved
- Timeline rows show only action, time and file name; full path, agent, tool and hash moved into hover tooltips, and write-chain group headers follow the same layout. The timeline header now reads real retention settings instead of hard-coded values.
- "Allow overwrite" now defaults to off: fresh installs require patch_note for existing notes or an explicit opt-in (switching work modes still resets the toggles, with a confirmation dialog).
- README screenshots refreshed to the 2026-12-11 UI (review tab, pre-approval diff modal, today view), replacing stale images; the old today/connection shot and any dead-label images were removed.
- Renamed the Provenance label from "Deposition info" to "Provenance" to avoid the deposition/capture ambiguity.

## [1.6.2] - 2026-12-09

### 修复
- 采纳待审写入时把重放生成的快照 id 记入审批决定，时间线可直接「查看快照」；本次未建快照时不挂历史快照
- 发版准备按脚本自身位置解析仓库根，仓库外调用不再 ENOENT
- 清理两处 lint 警告：语义查询期门禁改用 instanceof TFile 收窄，计时器回退不再依赖 globalThis
- 读接口门禁统一生效：关闭「允许读取」后统计、时间线、速记、工作日志、待办等读接口一律拒绝，列表结果不再夹带越权路径的条目，越权单条查询返回 403
- MCP 桥接把插件侧的状态码与业务错误码原样透出给 Agent，不再只剩一句文本
- 超大待审写入的预览按上限截断：差异弹窗顶部明示未预览到的部分，采纳前需二次确认才落盘完整内容，审批记录标记预览被截断
- 局部修改与属性更新以落盘那一刻的当前内容为基线重算，并发编辑不会被旧副本覆盖，回退前的快照也取当前内容
- 待审写入挂起时按库内实际状态判定目标是否存在，已存在的空文件不再被当成「必须不存在」而无法采纳
- 数据文件损坏时不再用空库覆盖：坏文件改名保留、写入暂停、插件照常启动并给出「重置为新库 / 从备份恢复」两个出口；暂停期间不再生成备份，也不会清掉磁盘上可用的旧备份
- 从备份恢复数据后不再复活磁盘上已不存在的快照与早已处理完的待审写入
- 导出今日战报不再受 Agent「允许读取」开关限制
- 热力图切换指标不再改写设置里的默认指标
- 速记漫步的关联度分词覆盖扩展区生僻字，与检索和字数统计同口径
- 历史重建只补齐空的分布字段、不覆盖已有计数，单次写入词数封顶与实时统计同口径

### 新增
- 新增 MCP 工具 `get_pending_status`：Agent 可查自己的待审写入现在是待审、已采纳、已驳回还是已失效，可按 id 查单条或列出最近条目
- 写入接口支持幂等键，Agent 重试或重复提交同一条写入不再重复落盘，也不会多出一条待审写入
- 命令面板新增「复制嵌入代码」入口，可直接复制热力图与今日快照的代码块
- 设置页新增诊断日志的开关与查看入口，不再只能从命令面板打开

### 改进
- 工作模式「草稿」改名为「仅新建」，权限与落盘行为不变，各档说明写清能否修改已有笔记、是否直接落盘
- 切换工作模式时的确认文案按实际会被重置的权限开关生成，并说明该档的真实行为
- 速记、工作日志、待办勾选/委派/认领/完成与遗留待办快照这类条目式写入，落盘前也会存快照，现在都能回退
- 跨零点采纳待审写入仍写回挂起当天的日记与工作日志，并沿用挂起时算好的文件名
- 采纳待审写入后的提示里直接给出「回退」入口，本次没建快照或快照已被清理时改为说明无法直接回退
- 变更历史按该次变更自己的快照回退；关闭「修改前存快照」时不再显示注定失败的回退入口
- 连续天数在看板、战报导出与 Agent 读到的今日状态里口径一致，夏令时回拨日不再把同一天重复计入
- 专注采集开关成为唯一总闸，关闭后立即停掉进行中的专注且不记账，重启也不会把旧会话补记回来
- 语义索引的增量更新改为排队串行，笔记连续改动时检索结果不再因词频被重复累加而偏离
- 看板引导与设置页引导拆成两个独立开关，关掉一张不再连带另一张
- 画风命令改为直选菜单，与看板页脚一致，不再循环切换
- 日明细跟随热力图所选指标，选中「专注分钟」这类指标时也能读到当天数值
- 洞察卡片的「投入时间」改为「活跃与专注合计」，并说明同一段专注可能两边都计入、不是净时长
- 「单次写入词数上限」的说明写清只影响之后的写入，历史记录不会重算
- 待审与变更状态条的空状态按当前工作模式说明原因，自动执行与只读档不再显示「等待你的审查」

### 变更
- 术语统一：变更时间线改称「变更记录」，英文界面的采纳与回退统一为 Approve 与 Revert

### 测试
- 新增待审单条、同源批量与时间线只读预览的截断标注断言，测试桩记录已构造的弹窗以便核对调用点传参

### 工程
- 删除无调用的 `pendingPreviewAfter`，append 模式的最终文本仍由写入层还原

## [1.6.1] - 2026-12-08

### 修复
- 空内容笔记的回退副本按快照索引标记可再恢复，恢复不再不可逆；未登记的空文件仍按损坏中止，不会清空正文
- 任务结果引用支持非 .md 路径（如 .json 报告），不再因强制 .md 扩展名导致任务卡在 in-progress；越界与系统目录仍被拒绝
- 知识沉淀的 folder 显式拒绝绝对路径与盘符，不再被 normalizeFolder 静默改写成库内目录
- 发版准备缺少 [Unreleased] 时明确失败并提示先记录变更，不再自动插入空段后被 verify-release 以空 Release Notes 拦下
- 术语统一：待审队列统一为「待审写入」；已落盘修改改为「保留当前版本 / 回退到写入前」；笔记快照用「回退」，data.json 历史副本用「备份 / 恢复」
- 读取/写入接口的错误语义对齐 HTTP：笔记不存在返回 404、禁访标签 403、create 命中已存在 409，不再统一 500
- 诊断「复制日志」只导出当前展示的条目并标注总数，未展示记录不再被静默带走
- 简洁模式收起的高级设置项改用稳定的 data-setting-key 标记，切换语言或改文案后仍然生效
- 工作模式与权限开关取交集：未知或手改的工作模式即使写入开关为开也只读执行；加载时非法档位回落只读
- 回滚空笔记的待审项不再被误判为「目标应不存在」而无法采纳
- `writeDecisions` 结构损坏现在会被识别，写入暂停并保留恢复副本
- 语义检索在收紧禁止标签后立即排除相关笔记；修改标签设置时重建索引
- Agent 写入未收到文件变更事件时，窗口结算不再把 Agent 的内容计成人的写作
- 简洁模式首屏恢复显示基础与备份分区，与引导文案一致；搜索时临时展开全部分区、隐藏零命中分区并提示无结果
- Diff 仅在超大差异降级时提示「按整段变更展示」，普通省略未变更行不再误报
- 备份快照时间对损坏的 mtime 容错，不再抛 RangeError
- 速记页签补齐 tablist/tabpanel、方向键与焦点回归；时间线展开状态跨重绘保留
- 卸载向导空状态改用正确样式类；复制配置 JSON 生成失败时给出提示
- 快照恢复对空/损坏内容默认中止，笔记绝不被清空；创建时登记为空内容的快照（如空笔记的回退副本）可正常恢复；回退副本创建失败时中止恢复，当前数据保持不变
- 确认档下的快照撤销恢复哈希复验，采纳前用户编辑了目标笔记也能被检测，不会被旧快照覆盖
- MCP 路径守卫按后端同口径归一化后再校验，合法的前导斜杠路径不再被误杀；get_change_timeline 的 path 过滤串放行
- 审批弹窗在渲染层裁剪公共前后缀，超长文件只展示变更点前后各 40 行，避免逐行创建 DOM 冻结
- 所有目录输入统一走 validateFolderInput，拒绝绝对路径、反斜杠、`.`/`..` 与尾部点
- 一键配置保存失败时不再误报「已自动启用本地 API」，并把内存开关回退
- `list("today")`/`list("overdue")` 与 `listGrouped` 同口径排除无日期笔记，不再产生假逾期
- CJK 字数改用 Unicode 脚本属性覆盖全部扩展区；增量索引读失败回退文档数；CSV 转义覆盖前导空白
- 版本同步、MCP 冒烟、打包脚本改为相对脚本自身解析，仓库外调用也可正常工作；打包先校验再清理
- 严格端口解析（拒绝 0x/1e 等写法）；枚举参数显式传 null 报错，隐式必填串拒绝空串
- MCP 桥接对声明中的枚举与隐式必填参数做运行时校验（search_notes.mode、write_note.action、patch_note.mode/operation、manage_tasks、manage_changes），非法值明确报错，不再静默回退
- MCP 桥接拦截 path/folder/snapshotId 等参数中的 `..`、绝对路径、盘符与 NUL；get_workspace_state 单段失败只标记该段，其余状态照常返回
- 快照恢复按实际读取结果判定，快照缺失或读取失败一律中止，绝不清空笔记；恢复副本创建失败时中止恢复并保留当前数据，不再在没有回退保险时覆盖
- 恢复操作必须写入审批决策，不再因可选调用而静默缺失审计记录
- 采纳写入后同步同源待审项失败时记录诊断，不再中断审批决定与调用结案
- 语义索引跳过单篇读取失败的笔记并记录诊断，IDF 只按成功索引的笔记计算
- 一键配置支持客户端配置文件尚不存在的情况；回读内容无法解析时给出明确错误
- 知识分类按相对知识目录的首层子目录统计；任务逾期与写作热度只认文件名中的日期，日期目录不再造成误判
- 待办写入、草稿合并后移入回收站、复盘渲染、任务加载、战报导出失败均给出可见提示，不再静默失败或停在加载中
- 设置页目录输入统一校验（拒绝绝对路径、反斜杠、`.`/`..` 段与控制字符），非法端口在失焦时恢复为当前值
- 贡献分计算必须显式传入设置；CJK 字数统计覆盖扩展区与兼容区；Diff 增加单边行数上限，避免超长文件冻结审批弹窗
- 导出盐改用 CSPRNG，且不再随审计包导出；Agent 用量淘汰按键名删除，不再误删最新键
- MCP 冒烟新增非法枚举、隐式必填与路径穿越断言
- 待审写入采纳后，审批决定的 afterHash 取实际落盘内容，预览截断不再污染审计记录
- frontmatter 更新跳过 undefined 字段，不再写出 `key: undefined` 的非法属性
- 认领/完成速记时，速记不存在返回 404、非任务速记返回 400，不再以 500 返回
- 语义索引的向量化阶段单篇读取失败只跳过该文件，其余笔记仍走 embedding 结果
- 一键配置移除 YAML 条目限定在 mcp_servers 段内，其他段同名键不再误删；服务器 id 按字面量匹配
- 客户端配置备份脱敏覆盖未加引号的 `SEDIMENT_TOKEN = value` 写法
- 配置写入按下标缩进判定 mcp_servers 段结束，嵌套结构下不再把兄弟键并入或吞掉
- 诊断日志通道自身抛错不再冒泡，原始错误照常处理
- 一键安装/更新 AGENTS.md 失败给出提示；库根同名路径是文件夹时给出明确错误
- frontmatter 更新以 ApiError 返回 404/409，服务端能映射为正确状态码
- 笔记读取失败不再把字数基线清零，恢复后只统计真实新增
- 生成周复盘失败给出提示；卸载时停服务失败仍会保存数据
- 卸载客户端时缺少路径分隔符不再误删父目录
- 工作模式未知值时按最小权限处理，不再默认开放写入
- 目录归一化统一反斜杠并解析 `.`/`..` 段，设置值无法越出库根；addKnowledge 仍显式拒绝越界写法
- 完成 Agent 任务时校验并归一化 resultPath，越界路径与系统目录被拒
- 客户端配置不是合法 JSON 时给出可操作的修复提示，不再抛裸解析错误

### 工程
- 版本同步只替换 package-lock 根包版本，不再按缩进误改依赖版本；同步脚本路径改为相对脚本自身解析
- 单测束加载失败给出明确诊断并还原模块加载器；打包脚本缺少 main.js 时提示先构建；benchmark 启用 `--expose-gc`
- CI 与发布工作流增加并发控制与作业超时，发布 tag 经环境变量传递而不是直接拼入命令

### English

#### Fixes
- The MCP bridge now validates declared enums and implicit required arguments at runtime (search_notes.mode, write_note.action, patch_note.mode/operation, manage_tasks, manage_changes) and reports invalid values instead of silently falling back.
- The MCP bridge rejects `..`, absolute paths, drive letters, and NUL bytes in path-like arguments; a failing get_workspace_state section is marked individually while other sections still return.
- Snapshot restore now aborts when the snapshot is missing or unreadable, never clearing the note; restore also aborts if the recovery copy cannot be written, leaving current data untouched.
- Restores always record an approval decision instead of silently skipping the audit entry.
- A failed post-accept sync of related pending writes is logged as a diagnostic without interrupting the decision record or call settlement.
- The semantic index skips unreadable notes with a diagnostic and computes IDF only from successfully indexed notes.
- One-click setup now works when the client config file does not exist yet; an unparsable read-back produces a clear error.
- Knowledge categories are derived from the first subfolder below the knowledge folder; task overdue and writing-heat detection only use the filename date.
- Todo writes, trashing a merged draft, review rendering, task loading, and report export all surface visible errors instead of failing silently or hanging on "loading".
- Folder inputs in settings share one validator (absolute paths, backslashes, `.`/`..` segments, and control characters are rejected); an invalid port is restored to the current value on blur.
- Contribution scoring now requires explicit settings; CJK counting covers extension blocks; diff gains a per-side line cap to avoid freezing the approval dialog.
- Export salts use a CSPRNG and are no longer shipped inside audit bundles; agent-usage pruning removes the evicted key by name.
- The MCP smoke test adds assertions for invalid enums, implicit required arguments, and path traversal.
- Approval decisions now hash the actually landed content, so a truncated preview no longer pollutes the audit record.
- Frontmatter updates skip `undefined` fields instead of writing an invalid `key: undefined` property.
- Claiming or completing a missing memo returns 404, and a non-task memo returns 400, instead of 500.
- A per-file read failure during embedding build skips only that file; the remaining notes still use embedding results.
- Removing a YAML entry during one-click setup is scoped to the `mcp_servers` section, and server ids are matched literally.
- Config backup redaction also covers the unquoted `SEDIMENT_TOKEN = value` form.
- Config writes detect the end of the `mcp_servers` block by indentation, so nested structures no longer swallow sibling keys.
- A failure inside the diagnostic sink no longer masks the error the caller was handling.
- Installing or updating AGENTS.md surfaces failures; a folder at that path produces a clear error.
- Frontmatter updates raise ApiError with 404/409 so the server maps them to the right status codes.
- A failed note read no longer resets the word-count baseline; later edits count only real additions.
- Weekly review generation failures are surfaced; a shutdown that fails to stop the server still saves data.
- Uninstalling the client no longer removes a parent directory when the path has no separator.
- An unknown work mode falls back to least privilege instead of granting write access.
- Folder normalization unifies backslashes and resolves `.`/`..` segments so settings cannot escape the vault root; addKnowledge still rejects out-of-bounds inputs explicitly.
- Completing an agent task validates and normalizes resultPath, rejecting traversal paths and system folders.
- A client config that is not valid JSON produces an actionable fix hint instead of a raw parse error.

#### Engineering
- Version sync only rewrites the root package version in package-lock instead of matching by indentation; sync scripts resolve paths relative to themselves.
- Unit-bundle load failures produce a clear diagnostic and restore the module loader; packaging hints to build first when main.js is missing; benchmark enables `--expose-gc`.
- CI and release workflows gain concurrency control and job timeouts; the release tag is passed through an environment variable.

## [1.6.0] - 2026-12-04

### 修复
- 审计与回滚可信：快照按精确路径关联，恢复前先保存当前内容并写入审批决策，恢复动作本身可再撤销，避免把另一篇笔记的内容写进目标文件
- 待审写入队列满时返回明确的队列已满错误，不再静默丢弃最旧记录、留下无法处理的挂起调用
- 审批弹窗只计算一次差异并先裁剪公共前后缀，超大文件降级为按块展示，大笔记不再卡死
- 审批弹窗与决策记录补齐哈希、Agent、工具、时间与快照信息；快照被保留策略清理时给出可读提示
- 空文件不再被误判为新建导致审批必然失败；条目式写入冻结真实预览内容，不再展示未参与校验的哈希
- 加载时被丢弃的坏审计记录按集合汇总写诊断，不再静默消失
- 恢复 data 备份期间暂停保存，避免旧数据覆盖刚恢复的结果
- 时间线每次审批只记一条决定并绑定本次快照，不再重复计数或错配
- 导出支持 workLog 显式开关、路径哈希加盐，并对 CSV 回车与公式前缀做转义
- 关闭「允许读取」后，搜索、列表、活动上下文统一拒绝；关闭「允许新建」后，对不存在路径的追加与覆盖需要新建权限
- 目录黑名单拒绝尾随点/空格及控制与双向字符；更新 AGENTS.md 改用时间戳备份，备份失败不再提示成功
- 令牌重生成增加确认，禁止保存空令牌，非法端口就地报错；客户端卸载增加确认，复制配置按客户端生成
- Agent 可控字段增加长度预算；发布工作流固定 action SHA、按作业最小授权，并在发布前复用 lint、类型检查、测试与校验
- 发布校验要求 changelog 章节至少一条内容，并把 MCP 桥接纳入 dist 字节比对；ESLint 覆盖 scripts、tests 与 mcp-server
- 审批、恢复、速记等异步操作成功后才关闭弹窗，失败给出提示；切换笔记不再吞掉正在编辑的速记
- 今日卡的待审、采纳、驳回使用各自计数；Diff 双栏改为逐行对齐，并补齐来源信息与可访问状态
- 上手引导在尚无 Agent 调用时显示；健康检查徽章补齐背景与复选框标签
- 重建历史不再把只有 Agent 写入的日子伪造成人工写作；AI 写入按真实增量统计
- `reviewedChanges` 改用每次调用的 `reviewKey`，同毫秒同路径的调用不再共用结案状态，旧数据加载时自动补写
- 跨午夜勾选日记待办计入日记所属日期；速记先写日记成功再入库；批量驳回分别统计成功与失败
- streak 改用活跃天判定；日期格式化支持不补零 `M/D`；访问控制路径统一大小写；诊断按分类保底保留

### 新增与改进
- 审核页签与队列统一命名（审核 / 沉淀草稿 / 待审批写入 / 变更记录），术语表与 AGENTS.md 同步
- 变更时间线支持按写入链分组、按日期分组与时间范围筛选，可展开差异与快照对比
- 设置页新增搜索；简单/全部切换只切换样式，不再整页重建，滚动位置保留
- 有待审写入时看板直达审核页；页签补充 roving tabindex 与 aria 属性
- 速记筛选输入防抖；扫描缓存精确失效；时间线一次构建事件集并按路径索引快照；任务扫描并发上限

### 测试
- 新增时间线分组与时间范围、日期解析、跨午夜任务、审查键迁移等单测
- 确认模式测试改用真实 Store；Modal stub 补齐 `containerEl`；MCP smoke 增加真实 `tools/call`
- verify-release 校验 MCP 桥接源码逐字节一致

### English

#### Fixes
- Trustworthy audit and rollback: snapshots are matched by exact path, the current content is saved before a restore, every restore is recorded as an approval decision, and the restore itself can be undone—no more writing another note's content into the target file.
- When the pending-write queue is full, return an explicit queue-full error instead of silently dropping the oldest entry and leaving an unhandleable held call.
- The approval dialog computes the diff once, trims common prefixes/suffixes first, and falls back to block-level rendering for very large files, so reviewing large notes no longer hangs.
- The approval dialog and decision records now show hash, agent, tool, time, and snapshot; missing snapshots due to retention produce a readable notice.
- Empty existing files are no longer mistaken for new files (which made approval always fail); entry-based writes freeze real preview content and stop showing a hash that was never verified.
- Malformed audit records dropped at load are summarized into one diagnostic instead of silently disappearing.
- Saving is paused while a data backup is being restored, so stale in-memory data cannot overwrite the restored result.
- Each approval produces exactly one timeline decision bound to its own snapshot, with no duplicates or mismatches.
- Exports support an explicit work-log switch, salted path hashes, and CSV escaping for carriage returns and formula prefixes.
- Disabling "allow read" now blocks search, listing, and active-context too; disabling "allow create" requires create permission for appends/overwrites of non-existent paths.
- The folder denylist rejects trailing dots/spaces and control/bidi characters; updating AGENTS.md uses timestamped backups and no longer reports success when the backup fails.
- Token regeneration asks for confirmation, empty tokens are rejected, and invalid ports are reported inline; client uninstall asks for confirmation and copied config matches the selected client.
- Agent-controlled fields now have length budgets; the release workflow pins action SHAs, uses least-privilege jobs, and reuses lint, typecheck, tests, and verification before publishing.
- Release verification requires a non-empty changelog section and byte-compares the MCP bridge in dist; ESLint now covers scripts, tests, and mcp-server.
- Approval, restore, and quick-memo dialogs close only after success and report failures; switching notes no longer discards a memo being edited.
- The today card shows separate pending/approved/rejected counts; the diff view aligns rows line by line and includes source info and accessible states.
- The onboarding guide appears when no agent calls exist yet; health-check badges have backgrounds and checkbox labels.
- Rebuilding history no longer fabricates human writing for agent-only days; AI writing is counted by real increments.
- `reviewedChanges` now uses a per-call `reviewKey`; calls with the same millisecond and path no longer share one review state, and legacy data is backfilled on load.
- Checking off a task in a past daily note credits that note's date; memos are saved to the daily note before being stored; batch rejection reports success and failure counts separately.
- Streaks use the active-day rule; date formats support unpadded `M/D`; access-control paths compare case-insensitively; diagnostics keep a per-category floor.

#### Added and improved
- Unified naming for the review tab and queues (Review / Drafts / Pending writes / Change log), with the glossary and AGENTS.md synced.
- The change timeline groups by write chain and date, supports time-range filtering, and expands diffs and snapshot comparisons.
- Settings search; the simple/all switch only toggles styles instead of rebuilding the page, preserving scroll position.
- The dashboard opens the review tab when pending writes exist; tabs gained roving tabindex and ARIA attributes.
- Debounced memo filtering, precise scan-cache invalidation, a single timeline event build with path-indexed snapshots, and a concurrency cap for task scanning.

#### Tests
- Added tests for timeline grouping and time ranges, date parsing, cross-midnight tasks, and review-key migration.
- Confirm-mode tests now use the real Store; the Modal stub provides `containerEl`; MCP smoke performs a real `tools/call`.
- verify-release checks that the MCP bridge source matches byte for byte.

## [1.5.4] - 2026-12-04

### 重构
- 按「纯函数优先」拆分五个超长文件，原有导入路径与公共导出保持兼容：
  - `i18n.ts` 的英文词典移入 `i18n/dict-en.ts`，`t()` / `tf()` 实现不变
  - `store.ts` 的数据校验与清洗移入 `data/store-sanitize.ts`
  - `insights.ts` 拆出图表、摘要、年度画像三个子模块
  - `agent.ts` 拆出公共文案、待审写入、草稿与时间线四个子模块
  - `settings-tab.ts` 拆出纯函数、分区上下文与六个分区模块，设置项与渲染顺序不变
- 设置页统一走纯函数：工作模式切换重置权限、日期格式、备份份数与端口校验不再各写一份分叉逻辑
- 待审写入的失效项与同源子行合并为同一套渲染，独立项与子行的样式差异保持原样

### 测试
- 新增设置页纯函数单测：三档工作模式 × 五个权限开关（删除始终关闭）、日期占位符、备份份数与端口解析的边界输入
- 新增上手引导可见性单测：只有空库且未关闭时显示，关闭后空库也不再显示

### 修复
- 拆分后补齐 `insights` / `agent` 的原有公共导出，既有引用不受影响；端口设置复用统一校验函数
- 上手引导可关闭：空库看板的「开始使用 Sediment」与设置页的「首次使用检查」共用关闭状态并持久化，设置页保留「重新显示上手引导」入口

### 文档
- `lint-i18n` 的提示与注释改为指向 `src/i18n/dict-en.ts`，并更新拆分后过时的文件路径说明
- 新增社区协作文件：双语 issue 模板（缺陷 / 功能建议 / 联系入口）、PR 模板、`SECURITY.md` 与 `CONTRIBUTING.md`；README 增加 Star / Discussions 反馈入口

### English

#### Refactor
- Split five oversized files with a pure-function-first approach; existing import paths and public exports remain compatible:
  - Moved the English dictionary from `i18n.ts` to `i18n/dict-en.ts`; `t()` / `tf()` behavior is unchanged.
  - Moved data validation and sanitization from `store.ts` to `data/store-sanitize.ts`.
  - Split `insights.ts` into chart, summary, and yearly-profile modules.
  - Split `agent.ts` into shared copy, pending writes, drafts, and timeline modules.
  - Split `settings-tab.ts` into pure helpers, section context, and six section modules; settings and render order are unchanged.
- Unified settings rendering through pure functions: work-mode permission resets, date formats, backup counts, and port validation no longer have separate branching logic.
- Pending writes now render stale entries and same-source child rows through one path; standalone and child-row styling is unchanged.

#### Tests
- Added unit tests for settings pure functions: three work modes × five permission toggles (delete always off), date placeholders, and boundary inputs for backup counts and port parsing.
- Added a visibility test for the onboarding guide: shown only for an empty vault when not dismissed; stays hidden for an empty vault after dismissal.

#### Fixes
- Restored the original public exports from `insights` / `agent` after the split so existing imports are unaffected; port settings now reuse the shared validator.
- The onboarding guide can be dismissed: the empty-vault dashboard "Start with Sediment" card and the Settings "First-use check" banner share a persisted dismissed state, and Settings keeps a "Show getting-started guide" entry.

#### Docs
- Updated `lint-i18n` messages and comments to point at `src/i18n/dict-en.ts`, and refreshed outdated file paths after the split.
- Added community collaboration files: bilingual issue templates (bug / feature / contact links), a PR template, `SECURITY.md`, and `CONTRIBUTING.md`; README now includes a Star / Discussions feedback entry.

## [1.5.3] - 2026-12-02

### 修复
- 概览卡始终按贡献分聚合、取区间键，标签与数字一致（此前误按热力图指标求和）
- 活跃日不足时图表缩到最近 14 天，副标题追加「聚焦最近 N 天」，不再与「近一年」矛盾
- Agent 待办口径统一：徽章、摘要、任务列表共用 `isAgentTodoMemo`，排除已归档项
- 知识库现状卡补「未标状态」计数与说明，不再静默吞掉既非草稿也非已采纳的笔记
- 目录统计里搬迁前的旧路径标注「（已移走）」，不冒险重映射历史数据
- 摘要与地层补口径说明：新增词/贡献分只含人工写作，AI 写另列地层；AI 写按提交累计，覆盖式重写会重复计
- 大段捕获口径统一：新建与编辑路径均按 ≥200 词才计为「捕获」
- 周复盘在调用/审批流水达到 500 条上限时提示「更早记录可能未计入」
- 修正跨年期间 `#todo 12-01` 测试的时间炸弹（按顺延语义计算期望）

### English

#### Fixes
- Overview cards now always aggregate by contribution score and use interval keys, so labels and numbers match (previously they summed heatmap metrics by mistake).
- When there are too few active days, charts shrink to the latest 14 days and the subtitle adds "Focused on the last N days", no longer contradicting "Last year".
- Unified the Agent-todo definition: badges, summaries, and task lists share `isAgentTodoMemo` and exclude archived items.
- Added an "unmarked status" count and explanation to the knowledge-base status card; notes that are neither drafts nor accepted are no longer silently dropped.
- In folder statistics, legacy paths from before migration are marked "(moved)" instead of being remapped onto historical data.
- Clarified the scope of summaries and strata: new words / contribution scores include human writing only; AI writing is listed separately in strata. AI writing is counted per commit, so overwrite-style rewrites are counted repeatedly.
- Unified the long-capture definition: both new-note and edit paths count as a "capture" only at ≥200 words.
- Weekly reviews now warn that "earlier records may not be included" when the call/approval log reaches the 500-entry cap.
- Fixed the date-dependent `#todo 12-01` test around the new year (expectations now follow rollover semantics).

## [1.5.2] - 2026-12-01

### 修复
- 浅色主题下页签文字改用正文色，选中态改为浅紫柔底 + 深紫边框，待审徽章改为深色文字 + 主色浅底，对比度达标

## [1.5.1] - 2026-12-01

### 安全
- 本地 API 鉴权失败连续 5 次后临时锁定 60 秒；诊断日志不再记录来源地址，请求处理失败只记错误消息
- 备份目录拒绝 `.` / `..` 路径段；恢复备份时校验软链真实路径，禁止读取库外文件
- 敏感串脱敏不再跳过 4 个字符以下的短密钥

### 改进
- 知识沉淀列表扫描加 5 秒缓存；速记写入后只刷新列表并回到输入框
- Agent 待办认领 / 完成改为就地更新，不再整页重建
- 编辑会话记录改为不可变更新，避免并发编辑竞争

### 修复
- 自动备份改为等待落盘完成再继续，不再与下一次保存并发
- 同源批量采纳：stale 豁免清理移入 `finally`，rebase 失败也不会让兄弟项永久绕过检测
- 待审写入 id 改用加密随机数，避免碰撞与可预测
- 速记写日记改用 `vault.process`，连续写入不再互相覆盖；无锚点回退匹配比对整个 Callout，避免同一分钟首行相同的条目被误改
- 待办扫描缓存把文件大小纳入 key；「今日」作用域在数据层过滤已完成项；待审分页回退不再被强制保留 20 条
- 知识沉淀重复渲染：render 前移除旧卡片
- 批量采纳预检移除：每条采纳由 `approvePendingWrite` 独立复验锚点与内容哈希，单条锚点失效不再导致整批拒绝，失败项独立写入 failed 列表供逐条处理

## [1.5.0] - 2026-12-01

### 安全
- 元数据与图谱只读接口补禁止标签门禁，图谱邻居也按标签与访问模式过滤，防止被禁笔记泄露结构信息
- JSON 客户端 `.bak` 备份同样脱敏；保存点快照立即深拷贝；`agent` / `tool` / 审批记录与备份全文兜底脱敏
- 默认统计导出对 `folderWords` 目录名做短哈希，兑现「路径已移除」声明
- 确认档下的撤销写入改为挂起审批；备份清理只认插件生成的严格命名，不再误删用户自有 `data-*.json`

### 修复
- 同源批量：把要求目标不存在的写入拆出批量；采纳前全量预检锚点，失败整体拒绝，不留中间态
- 驳回与在途采纳的竞态：采纳过程中拒绝驳回，避免已驳回内容仍落盘
- 多待办自动完成改为逐级向上回溯，三级清单也能全链路勾选
- 校验时间输入（`25:99` 被忽略），「晚上12点」修正为 00:00；URL 冒号不再误判为父子分隔符
- 同文件被重复列举或渲染时去重；待审组头批量操作限制在当前分页可见项
- 知识沉淀分类按相对目录取第一段，不再恒为 `knowledge`
- 缩进层级只算列表符号之前的空白；`snapshot(opts.date)` 的筛选与落盘使用同一日期
- 番茄钟脏时间戳不再补记到 1970 年；浅色主题 active 胶囊改用深字 + 柔底，热力格点击有明确选中态
- `setPlaceholder` 中文纳入翻译与 lint 覆盖；速记操作按钮键盘聚焦时可见

## [1.4.6] - 2026-12-01

### 安全
- 库内备份与恢复副本不再写入访问令牌；恢复数据时回填当前令牌，且只覆盖数据域、不回滚当前设置
- 移除 `window.Sediment` 全局写入面；客户端 `.bak` 备份脱敏，并在设置页提示令牌等同密码
- `obsidian://sediment` 写入默认关闭，限制单条 2000 字，仅 `open=1` 才打开面板
- 符号链接检查覆盖新建文件场景：父目录软链指向库外同样拒绝

### 改进
- 待办扫描按路径与 mtime 缓存，语义索引改为单文件增量更新，大库交互更流畅
- 看板待办按日期固定排序，超 30 条可展开；待审数统一为 20 条分页；待审驳回增加二次确认
- 页签 / 时间范围 / 指标选中态改为深色文字 + 柔底，主按钮白字对比度过 AA
- 速记 `#todo` 支持父项独占一行 + 项目符号子项的多行写法，快捷按钮插入可直接改写的样例
- 多待办的最后一个子项完成时自动勾选父项，无需再点一次
- 同源批量预览按真实采纳顺序叠加混合写入，不再只显示单条差异

### 修复
- 非法日期回退今天；`3.5 小时` 不再被误拆成编号项；标题匹配不再命中 `###` 子标题
- 勾选待办前复验行文本，避免行号漂移勾错行；非日记笔记的 `#task` 进入「未安排」而非假逾期
- 速记提交 / 贴图补错误处理与图片白名单；日记格式含 `/` 时逐级建目录
- 行号非法返回 400 而非 500；补齐英文漏译并扩展 i18n lint 覆盖面
- 待办字号、焦点态、逾期标记与 CSS 死规则清理，去掉全卡磨砂以提升性能

## [1.4.5] - 2026-11-30

### 修复
- 批量采纳同源 patch 时豁免落盘触发的 stale 标记，消除采纳后残留的「目标已删除/移动」幽灵项

## [1.4.4] - 2026-11-30

### 改进
- 今日页首屏指标改为 Agent 视角：调用次数、待审/采纳/驳回、AI 写入字数与审批完成率，不再以人类写作字数为主指标
- 本周复盘改为 Agent 复盘：按 agent 聚合调用、AI 字数、采纳/驳回与待审积压；保留「我的认识/下一步行动」手写区

## [1.4.3] - 2026-11-27

### 改进
- 待审写入的「预览并审批」弹窗放大，两栏更宽、可视区域更高
- 预览支持「差异 / 渲染预览」切换：差异保留逐行高亮与行号，渲染预览展示 Markdown 最终排版效果

## [1.4.2] - 2026-11-26

### 改进
- 「Agent 变更审查」卡片明确提示已审查项仅为变更记录、无需处理，徽章悬停也给出说明，避免误解为待办

## [1.4.1] - 2026-11-26

### 修复
- 「Agent 变更审查」改为最近变更列表：已采纳/已审查的写入仍保留「差异」「恢复」入口，只是标为已审查且不计入待审徽章，不再需要二次点击

## [1.4.0] - 2026-11-26

### 修复
- 采纳待审写入后自动将关联调用标记为已审查，确认模式下不再需要在「变更审查」里二次点击
- 修正待审写入即时刷新与调用挂起的顺序，避免挂起中的调用短暂出现在「变更审查」

## [1.3.9] - 2026-11-26

### 修复
- 待审写入新增/移除时触发界面软刷新，「确认后写入」模式下 Agent 写入能立即在看板出现，无需切换标签或等待其它刷新

## [1.3.8] - 2026-11-26

### 修复
- 知识笔记 `source` 为自定义值（如来源文档列表）时不再误报「来源未登记」
- 「标记为人工」前校验已有来源，避免覆盖笔记原有的 `source` 信息

## [1.3.7] - 2026-11-25

### 修复
- 待审写入的启动对账推迟到 Obsidian 文件索引就绪后执行，修复重启时把目标仍存在的待审项误标为「目标已删除/移动」的问题
- 失效待审项新增「重新检查」操作：目标仍在且内容与 beforeHash 一致时可就地恢复，无需让 Agent 重发

## [1.3.6] - 2026-11-24

### 修复
- 快照文件名校验放行中文、空格与常见标点，修复中文路径笔记的「差异对比」左栏空白、全部算作新增行的问题；同时修复这类快照无法通过「采用备份」恢复（误报「非法快照文件名」）

## [1.3.5] - 2026-11-24

### 修复
- 速记 / 看板 ribbon 图标改用 `revealLeaf` 激活视图，修复右侧栏处于折叠状态时点击图标「没反应」的问题（手工安装的新库更容易触发）

## [1.3.4] - 2026-11-24

### 改进
- `release:prepare` 在 CHANGELOG 缺少 `[Unreleased]` 标题时自动插入空段再定稿，避免上次发版后新增 commit 却未写 CHANGELOG 时发版失败

## [1.3.3] - 2026-11-24

### 改进
- 加入 `.gitattributes` 统一 LF 行尾，避免 Windows 与 Linux CI 之间的行尾差异导致构建后 tree 变脏、CI 校验失败

## [1.3.2] - 2026-11-23

### 变更
- 今日页「智能体工作日志」空卡改用紧凑空状态样式（`sd-card-empty`），与智能体工坊的审核卡保持一致。
- 修复发布标签带 `v` 前缀导致社区目录无法匹配版本的问题：发布工作流只对纯数字 tag 生成 Release，`release-prepare` 与 `verify-release` 强制拒绝 `v` 前缀。

## [1.3.1] - 2026-11-23

### 改进
- AGENTS.md 内嵌规则补全为与 `examples/AGENTS.md` 完整版一致（含 confirm 挂起语义/pendingId、路径白名单、提示词注入警告、非沙箱声明、工具速查表）；新增单测校验两者正文一致
- 设置页「一键安装 AGENTS.md」在文件已存在时提供「更新规则」按钮，覆盖前自动备份为 `.bak`
- 整理发布产物：`dist/` 不再入库（改为 .gitignore），CI tree-clean 检查同步调整；修正内置安装说明里过时的「手动复制 mcp-server/index.mjs」步骤——桥接脚本现由一键配置自动落盘。安装仍支持 BRAT 与手工三件套两种方式

## [1.3.0] - 2026-11-23

### 改进
- 品牌命名统一：移除遗留的 Pulse 命名，`PulseData`/`PulseSettings`/`PulseSettingTab` 改为 `Sediment*`，UI 文案去掉「脉冲」
- confirm 档有待审写入时主动弹通知；重建历史统计会报告读取失败的笔记数
- MCP 驳回回执：驳回原因（user_rejected/stale）写入变更时间线，Agent 可通过 `get_change_timeline` 查询结果

### 安全加固
- HTTP 响应加 `Cache-Control: no-store` 并校验 Host/Origin 仅回环来源；鉴权失败时排空 POST 请求体
- frontmatter 值去换行防注入；撤销操作也校验禁止标签并记审计路径
- 客户端配置原子写入 + 回读校验 + `.bak` 权限收紧；`safeAgentPath` 增加符号链接库外边界检查；备份绑定保存点快照

### 安全
- 修复权限绕过：`get_active_context` 现在与其他读接口同口径校验白名单与禁止标签；黑/白名单目录比较改为大小写不敏感（兼容 Windows NTFS）；写路径也检查目标文件的禁止标签
- 诊断与工具流水落盘前用令牌脱敏；访问令牌必须用 CSPRNG 生成（拿不到则报错，不再降级到可预测随机），设置页改为密码框 + 显示切换
- 快照恢复文件名加白名单校验，阻止路径穿越；data.json 数组元素加载时逐项校验，畸形条目被过滤而非让下游抛 500
- 一键配置客户端后若本地 API 未启用则自动打开，避免 MCP 客户端连不上

### 改进
- 一键迁移补齐两个缺口：迁移后自动同步 Obsidian 核心「日记」插件目录（仅当它仍指向旧目录时改写，失败降级为手动提醒）；新增「撤销迁移」按钮，可把目录搬回旧位置并还原插件路径与设置，记录持久化在 data.json，部分失败时保留以便重试
- 待审写入的采纳/驳回永久记入变更时间线，可追溯、可查询；新增「一键安装 AGENTS.md」把护城河从手动约定变成产品入口
- 代码结构：拆出 `errors.ts` 打破 api↔api-review 循环依赖；抽出工作模式标签/插件目录判断/getFullPath 等重复逻辑；拆分看板与设置页的大渲染函数
- AgentApi 按职责拆成 6 个 mixin 模块（queries / note-queries / note-writes / patch / tasks / knowledge），`api.ts` 从 ~1250 行降到 ~540 行，对外 API 与行为完全不变

### 文档
- 更新 manifest/package 描述为「本地优先、可审计的 AI 写入层」，与产品定位一致；清理 CHANGELOG 中失效的文档引用

### 测试
- 单测从 229 增至 256：覆盖权限绕过、令牌脱敏、数组校验、快照恢复、驳回留痕、日记同步、旧目录迁移、健康扫描、导出冲突、配置移除等

## [1.2.9] - 2026-11-22

### 变更
- 智能体工坊的四张审核卡（草稿 / 待审写入 / 变更审查 / Agent 待办）改为始终显示：队列为空时展示紧凑空状态卡，不再整卡隐藏，避免「没数据就什么都不显示」的突兀感。

## [1.2.8] - 2026-11-22

### 修复
- Hermes Agent 探测路径：Windows 下改用 `%LOCALAPPDATA%\hermes\config.yaml`（此前错误地探测 Roaming 与 `~/.hermes`，导致本机已安装却检测不到）；POSIX 仍用 `~/.hermes/config.yaml`。

## [1.2.7] - 2026-11-22

### 新增
- 一键配置新增 4 种客户端：Claude Code（JSON）、OpenAI Codex（TOML）、Hermes Agent（YAML）、VS Code / Copilot（JSON），共支持 14 种。新增格式适配层以纯文本方式 upsert TOML/YAML 的 MCP 段，不引入新依赖。
- 设置页客户端列表改为「已检测到的优先显示 + 未检测到的折叠展示」，始终可见完整支持范围。

## [1.2.6] - 2026-11-22

### 修复
- 空库引导第一步补充明确设置路径；页脚与热力图折叠条的间距微调。
- 有笔记但统计数据为空时（如重装插件后）显示恢复提示，避免误以为统计损坏。

## [1.2.5] - 2026-11-22

### 变更
- 界面/信息架构调整：今日页新增审计摘要条并把差异化信号前置；空库时显示三步引导卡而非空白统计；统计页层级从三层压到两层（脉冲概览并入地层、年度画像子页签提为一级）；连接状态卡归入智能体工坊；动作按钮加跳转提示；「重绘看板」改为「刷新视图」。
- 智能体工坊审核队列总览条常驻，避免 0→1 项时的高度跳动。
- CSS 补齐变量体系：新增间距阶梯与语义色变量，硬编码颜色收敛到 5 处定义。

## [1.2.4] - 2026-11-22

### 变更
- 工程工具链升级：接入 `eslint-plugin-obsidianmd` 本地复现审核器规则（不再等外部审核才发现）；ESLint 9 扁平配置 + typescript-eslint 8，CI 增加 `npm audit --omit=dev` 生产依赖漏洞扫描。
- 新增 `npm run check` 聚合全部校验，`audit:prod` 单独扫生产依赖。

## [1.2.3] - 2026-11-22

### 文档
- 新增 `examples/AGENTS.md` 模板：告诉编码 Agent 一律通过 MCP 写入、confirm 档等待人工审批、不要把令牌写进笔记；中英文 README 明确建议把它复制到库根目录作为 `AGENTS.md`。

## [1.2.2] - 2026-11-22

### 修复
- 专注计时多实例误判后不再卡死：提示文案给出恢复路径，知识地层页按钮变为「接管专注计时」，也可从 `start()` / `toggle()` 直接接管。
- 所有用户可见文案中的「番茄钟」统一为「专注计时 / 专注」，与 1.2.1 的定位调整保持一致。

## [1.2.1] - 2026-11-22

### 变更
- 番茄钟重新定位为「专注时长采集」：入口从今日页主操作行移到知识地层页，按钮空闲时显示「开始专注（记入统计）」；新增 `focusTrackingEnabled` 设置（默认开），关闭后不显示按钮且地层专注层为 0。专注数据仍只写入当日统计与导出，不进入变更时间线。

### 修复
- 处理 Obsidian 审核器告警：恢复 Node 模块类型化封装消除 `no-unsafe-*`；移除 `AgentApi` 的类/接口合并，改为显式委托；设置页用 CSS 类替代直接样式赋值；时间线用 `createEl` 辅助；`onunload` 改为同步签名；`window.setTimeout` 跨窗口兼容；跨窗口 `instanceof`。

## [1.2.0] - 2026-11-22

### 新增
- 产品定位调整为「本地可控的 AI 写入审计层」：README / 威胁模型 / Agent 接入示例重写，明确与会话内 diff 类工具的差异。
- 变更时间线：合并调用流水、待审写入、审批决定与文件桥决策，形成可检索、可过滤的审计事件流。
- 审计包导出（JSON / CSV，默认脱敏）。
- MCP 新增只读工具 `get_change_timeline`（13 → 14 工具，`AGENT_API_VERSION` 保持 1）。
- 新增 `examples/`：Claude Code skill、OpenCode / Cursor 配置片段与威胁模型文档。

### 变更
- 审批决定记录时间戳，兼容读取旧的字符串格式。
- 热力图 / 速记 / 番茄钟等降级为配套视图，实验性功能默认关闭且不再作为主卖点宣传。
- 设置页新增「简洁 / 全部」详略切换：默认只显示约 12 项审计核心设置，统计权重、检索增强与实验性选项收进「全部设置」；所有字段与已有设置值保留。
- 变更时间线默认只显示写入相关事件并每页 20 条，可勾选「包含只读调用」与「显示更多」。

## [1.1.1] - 2026-11-21

### 修复
- 生成文件统一按 LF 写出：修复 Windows 上固化 CRLF 导致 Linux CI 构建产物与仓库不一致、dirty-tree 校验失败的问题。

### 变更
- 代码结构整理（不影响功能）：`version-bump.mjs` 归位到 `scripts/`；`tracker.ts` 从单文件目录平铺到 `src/`；`AgentApi` 的纯函数与审核队列分别抽到 `api-helpers.ts` / `api-review.ts`；单测拆为 `tests/suites/` 四组并共享 `tests/helpers.ts`。

## [1.1.0] - 2026-11-21

### 修复
- 确认（confirm）档：人工审批的预览与落盘内容绑定（挂起时记录 `before` 的 SHA-256，采纳前复验；目标在挂起后被修改或抢先创建则拒绝采纳），并把「修改」事件纳入失效判定。
- 本地 API：每次请求使用独立的写上下文，杜绝并发请求串 agent / 待审 id；同一待审项并发采纳只落盘一次。
- 数据存储：保存串行化 + 失败退避重试，备份文件名加秒/毫秒/随机后缀避免并发覆盖，恢复前等待在途 IO 结束；插件卸载时先关 HTTP 再冲刷保存。
- 本地 API：GET 与失败响应（401/400/413/404/500）不再写审计流水；HTTP 服务配置变更串行化，关闭时主动断开 keep-alive 连接。
- Agent 变更审查：无旧快照的新建类写入也提供「标记已审查」，徽章不再只增不减。
- 权限门禁：`claimAgentTask` / `completeAgentTask` 接入 confirm 挂起；`addKnowledge` 最终路径统一过 `safeAgentPath`；待审重放改为运行时校验参数，损坏记录返回 400 而非 500。

### 改进
- 性能：今日页待办一次全库扫描分组，工坊徽章/草稿/来源卡共用扫描缓存，审核列表快照批量列举，热力图 tooltip 缓存；自动刷新不再打断输入。
- 实验性功能：月相日历、速记漫步、月报海报、多画风切换收进设置分区，默认关闭。
- 统计口径：明确贡献分封顶、粘贴词数、活跃时间估算与地层 AI 归属；日均按有记录天数计算。
- 工程：open full TypeScript strict、测试独立 typecheck、ESLint/stylelint 与发布校验进入 CI；移除源码文本 grep 式伪测试。

## [1.0.11] - 2026-11-21

### 修复
- 看板待办只扫描日记目录与带 `#task` / `#todo` 的笔记；模板和知识笔记里的验收清单、完成标准不再被误当成待办，避免同一份检查项反复出现在今日/遗留。
- 确认（confirm）模式：挂起写入不再重复计入变更审查；采纳后转入变更审查并保留回滚入口，驳回后移除对应调用流水，不留「目标已删除」的幽灵审计行。

## [1.0.10] - 2026-11-21

### 修复
- 智能体工坊：目标已删除/移动的变更记录不再静默隐藏，改为显示「目标已删除/移动」失效行并提供「标记已审查」，页签徽章与变更列表口径一致。

## [1.0.9] - 2026-11-21

### 新增
- 看板「连接与调用状态」改为按客户端展示：累计调用、近 24 小时、近 7 天、最近调用时间与工具；最近 5 分钟有调用时显示活跃徽章。
- 未带署名的调用统一显示「未署名客户端」，已知客户端 id 映射为可读名称（Qoder、Cursor、Claude Desktop 等）。
- 新增按客户端的调用聚合持久化（小时桶/日期桶），累计数与长窗口不再受 500 条调用流水上限影响；旧数据升级时按现有流水一次性重建。
- 状态卡每 30 秒原地刷新活跃徽章与窗口计数，不整页重绘、不打断滚动。

### 审核整改
- 新增类型化 Node 包装层 `src/utils/node.ts`：`fs`/`os`/`http`/`crypto` 只经该层调用，审核器不再把 Node 内置模块判为 `any`，`no-unsafe-*` 告警清零。
- `tsconfig` 的 `lib` 提升到 `ES2020` 并开启 `strictBindCallApply`，消除 `trimEnd`/`flat`/`flatMap` 与 `bind` 相关的误报。
- 浮动窗口兼容：提示框与海报绘制改用 `ownerDocument`，不再依赖全局 `document`。
- 字符串转换改为显式 `typeof` 判定，消除 `no-base-to-string`。
- 设置页刷新统一走私有 `renderSettings()`，类内不再反复调用已弃用的 `display()`。
- 生成文件 `src/changelog.ts`、`src/agent/bridge-source.ts` 纳入版本库，审核检出无需先构建即可完整审阅。
- CHANGELOG 历史条目移除配置目录名硬编码，避免 `hardcoded-config-path` 告警。

## [1.0.8] - 2026-11-21

### 审核整改
- 清理自动审核的代码卫生告警：删除未使用的导入与变量，用类型谓词替代多余断言，笔记链接读取统一走 `frontmatterOf`，本地 API 服务器句柄改用 `ReturnType<typeof createServer>`。
- README 与中文 README 补充行为披露：看板统计仅在本地枚举库内笔记路径与元数据，不上传；剪贴板写入只发生在点击「复制」时。

## [1.0.7] - 2026-11-21

### 上架反馈
- 主 `README.md` 改为纯英文文档，完整中文说明移到 `README.zh-CN.md`，两份文件顶部互链；修复自动审核「README 不含英文」的误判。
- 版本徽章同步与发布校验同时覆盖两份 README，单测新增「主 README 不得含中文字面量」断言。

### 审核整改
- 移除全部 `innerHTML` / `insertAdjacentHTML` 写入：图表、横幅、热力图与提示改用 `createEl`/`createDiv` 与受信任 SVG 插入函数。
- 用 Obsidian 原生确认弹窗替换全部 `window.confirm`，取消时恢复按钮与下拉框状态。
- 移除 `require()` 动态加载：`fs`/`os`/`http`/`crypto` 改为静态导入，删除 `builtin-modules` 依赖并显式声明 Node 外部模块。
- 不再硬编码配置目录名：恢复副本、备份目录与 Agent 路径保护统一使用 `Vault#configDir`。
- 删除文件改用 `FileManager.trashFile()`，速记草稿改用 `App#loadLocalStorage`/`saveLocalStorage`，内联样式改用 `setCssStyles()`。
- 设置页标题改用 `Setting#setHeading()`，清理未使用变量、冗余断言与正则转义。
- 清理 CSS 审核警告：移除重复的 `background` 回退、去掉全部 `!important`（改为更具体的按钮选择器）、移除部分支持的 `text-decoration-color`；热力图月份轨道改用格子尺寸变量，调整格子大小时标签仍对齐。
- `minAppVersion` 提升到 `1.8.7`，与上述 API 的最低版本要求对齐。

## [1.0.6] - 2026-11-21

### 上架反馈
- 移除 OpenCode 版本命令探测：插件不再调用子进程模块；新配置统一按 OpenCode v2 布局写入，已有配置仍按形状判定 v1/v2。
- README 明确 Node `fs` 的用途边界（MCP 客户端配置、插件内桥接脚本、快照目录），并声明不执行 shell 命令。

## [1.0.5] - 2026-11-21

### 上架反馈
- Release 资产只保留 Obsidian 会下载的 `main.js`、`manifest.json`、`styles.css`；不再上传 `mcp-server/index.mjs` 与整包 zip。
- 发布工作流为三个资产生成 GitHub build provenance attestations（`actions/attest@v4`）。
- README 手动安装改为下载三个文件；Agent 桥接脚本仍由插件在配置时写入。

## [1.0.4] - 2026-11-21

### 上架准备
- `manifest.json` 标记 `isDesktopOnly: true`：一键配置、快照与卸载依赖 Node 文件系统与子进程，移动端不再安装。
- README 补充网络使用与库外文件访问披露：本地 Agent API 仅监听 `127.0.0.1`、Ollama 走本机回环并可回退、客户端配置读写位于用户主目录/APPDATA、无遥测与云上传。
- 发布标签改用不带 `v` 前缀的版本号，满足社区目录的 Release 版本匹配；发布工作流同时接受 `v*` 与数字开头标签。

## [1.0.3] - 2026-11-21

### 修复
- 「一键迁移」在目标 `Sediment/` 尚未创建时失败：Obsidian 的 rename 不会自动创建目标目录，现在移动前逐级补建目标目录（含嵌套子目录）。
- 快速重开 Obsidian 时番茄钟被误判为「另一实例正在使用」而禁用：正常关窗/重载会写同步释放标记，下次启动立即接管；真正多开与崩溃残留仍由心跳窗口保护。

## [1.0.2] - 2026-11-21

### 新增
- 待审写入失效检测：目标被删除/移动后标记 stale（启动对账 + 删除/重命名即时标记 + 采纳前复验），失效项只允许驳回后由 Agent 重发。
- 看板「知识库现状」卡：实时扫描知识库总量、待审草稿、已采纳、来源未登记，与历史活动统计口径互补。
- Agent 在知识库目录新建笔记自动登记 `source: agent` 等来源属性；工坊新增「来源未登记」卡，可一键标记为人工来源。
- 笔记健康度扩为六项：新增草稿滞留（14 天）、疑似重复标题、空壳笔记。
- 周复盘、知识笔记、工作日志、健康任务与检索标题支持英文输出。
- 可选 Ollama embedding 语义检索（默认关闭，不可用自动回退 TF-IDF）；设置新增「检索增强」分区。
- 社区市场提交清单改为本地维护（不入库），manifest 描述改英文。
- 文件桥（实验，默认关闭）：非 MCP 智能体可把 `write_note` / `patch_note` / `add_knowledge` 提案写入插件目录 `bridge/proposals/`，导入工坊待审队列；采纳/驳回结果写入 `bridge/decisions/` 供智能体轮询。现有 MCP 通道与工具不变。

### 改进
- 统计口径区的 5 项权重收进「高级权重」折叠区，封顶两项保持可见。
- 五项默认目录统一收进 `Sediment/`（日记、复盘、Agent 日志、知识沉淀、备份），避免与库内既有目录撞名；设置页新增「旧版目录迁移」按钮，按文件逐个移动并保留 Obsidian 链接，冲突目录整体跳过、失败自动回滚，仅迁移仍是旧默认值的目录。

## [1.0.1] - 2026-11-20

### 改进
- 发布流水线升级 Node 22 运行时：checkout v7、setup-node v7、action-gh-release v3（v3 仅运行时迁移，输入不变），消除 GitHub Actions Node 20 弃用警告
- CI 构建 Node 18（已 EOL）升级 22 LTS

## [1.0.0] - 2026-11-21

### 新增
- OpenCode 一键配置 v1/v2 双布局适配：按配置形状判定（v1 直挂条目优先，其次 mcp.servers），形状无线索时按本机 OpenCode 版本探测，探测失败默认 v2；写入原生结构（type:local + command 数组 + environment），v2 用对象 timeout、v1 用 enabled + 数字 timeout
- 配置迁移自愈：写入 v2 时清理 v1 直挂残留，写入 v1 时清理 servers 内旧条目并移除空 servers 键，避免旧版误读
- Windsurf Next 客户端候选（~/.codeium/windsurf-next/mcp_config.json）
- 一键配置单元测试 +12（布局判定、双布局写入、迁移清理、桥接复用、片段输出、候选路径）；另加审核行可读性与恢复入口迁移回归 2 项，全量 153 项

### 改进
- 数据快照恢复列表从智能体工坊挪到设置页备份分区（保留份数下方），工坊回归纯审核队列（草稿/待审写入/变更审查/Agent 待办）；恢复安全流程不变：二次确认→恢复副本→格式校验→写回重载

### 修复
- OpenCode 一键配置不生效：此前对所有客户端写 Claude 风格条目（command 字符串 + args），OpenCode v1/v2 均不识别；现按客户端原生 schema 写入，实测 `opencode mcp list` 连接成功
- Cline 配置路径修正：CLI 为 ~/.cline/data/settings/cline_mcp_settings.json，VS Code 扩展为 globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json，原 ~/.cline/mcp_settings.json 两者皆非
- Cline 条目不再写 timeout：Cline 按秒解释，写 60000 会被误读为 60000 秒；其余客户端保持 60000 毫秒
- 移除无效候选 ~/.opencode.json：OpenCode 任何版本都不读取该位置
- isAgentConfigured 兼容 OpenCode 双位置（v1 直挂与 v2 servers），已配置状态不再漏报
- 审核行可读性：审批按钮 mod-cta 白字落浅底（对比度 1.1:1 全隐形）恢复强调底+显式字色（5.70:1）；待审写入/变更审查/快照恢复行不再复用 112px 元信息列与 faint 10px（485px 内容截到 112px、2.85:1），改独立布局占满剩余宽 + muted 11px（5.74:1）+ 悬停全文提示

## [0.9.8] - 2026-11-20

### 新增
- 确认（confirm）工作模式真实生效：Agent 写请求挂起为「待审写入」，在智能体工坊逐条差异预览、采纳或驳回；目标文件在挂起后被修改时采纳报版本冲突，避免覆盖人工编辑。默认工作模式即 confirm，此前版本该行为未落地，本版起强制执行
- data.json 数据快照：备份快照列表与一键恢复（恢复前二次确认、自动创建恢复副本、失败显著告警）
- 知识地层剖面主视图：人/AI/任务/专注按月堆叠成地层横截面，热力图降为附属视图
- Agent 页签待审数量徽章（草稿+变更+待审写入之和，为 0 不显示）
- 一键配置自愈：库内旧版桥接脚本自动刷新为插件内嵌版本，协议升级后无需手工清理

### 改进
- Agent 权限门禁统一：黑名单/白名单/操作权限收敛到 access.ts 单一规则源，覆盖笔记/速记/委托/工作日志/任务快照/日记等全部写路径；人用 UI 操作不受 Agent 门禁影响
- 设置面板按分区重组；切换工作模式提示将重置权限开关，权重输入防抖，移除无效的「允许删除」开关
- i18n 补齐：模态框、命令名、启动与失败提示等全部走翻译；新增 CI 检查防止未翻译中文字面量再进 UI
- 图表可访问性：SVG 输出补 role/aria-label，多序列趋势图加图例，热力图格子改用自定义 tooltip
- 本地 API 传输加固：令牌只走 Authorization 头并常量时间比较，请求体超限返回 413，畸形 URL 返回 400，500 错误信息白名单化；桥接脚本加请求超时、响应体与 stdin 缓冲上限，畸形 JSON 断开连接
- 存储可靠性：加载时损坏字段防护（含待审写入）、保存失败提示节流、备份写入失败不再静默当作成功
- 番茄钟：多实例接管、计时漂移校正、跨天结算
- 关键 catch 点改用 logError 统一记录（控制台+带上限的诊断列表），不再静默吞错
- 发布校验新增 README 版本徽章与 versions.json 版本键断言
- 品牌图标更新，速记视图独立图标；深色主题导航与浅色主题徽章对比度修复；移动端/触控可用性改进

### 修复
- 一键配置回归：鉴权升级后库内旧桥接与新服务端不匹配导致全部 401，「重新写入」时自动刷新桥接
- 地层专注层改按每日专注分钟聚合，早期月份不再因会话记录截断而虚假归零
- 洞察页死交互、aria 转义、海报跨年月份循环、画布主题色读取等视图问题
- 速记弹窗支持 Ctrl+Enter 提交、空文本保存提示；任务完成按钮防双击；速记长文本行数钳制

## [0.9.7] - 2026-11-20

### 改进（代码结构）
- 看板主视图按页签拆分：`views/dashboard/sections/` 下 today / insights / agent 三个渲染模块，主视图从 ~1300 行降到 523 行，仅保留生命周期与共享辅助方法
- 抽出纯 SVG 图表函数到 `utils/charts.ts`，看板不再内联生成图表逻辑
- 抽出 Agent 访问策略纯规则到 `agent/access.ts`（黑名单/白名单/操作权限/分类推断），可单测
- `main.ts` 的 16 个命令注册抽成 `registerCommands()`，`onload` 更清晰
- 统一生成文件策略：`changelog.ts` 与 `bridge-source.ts` 均由构建生成并加入 `.gitignore`

### 修复
- 修复版本号徽章在多段版本号下每次构建重复追加尾号的 bug
- 左侧功能栏图标改用新的 Sediment 品牌图标

## [0.9.6.1] - 2026-11-20

### 修复
- 速记搜索框：修复输入时结果被追加到列表末尾、跳到知识区下方的 bug；新增「匹配 N 条」实时计数，搜索效果可见
- 切换页签时滚动位置归零，避免内容被吸顶导航挡住
- 横幅不再被吸顶导航遮盖
- 新增 Sediment 层理品牌图标，接入导航栏与视图图标

## [0.9.6] - 2026-11-20

### 修复
- Agent 时间显示改为本地时区：工具调用/变更审查/最近调用/诊断日志的时间不再显示成 UTC（如 05:30 实为本地 13:30），「今日」统计也按本地日期判定
- 顶部导航吸顶：主导航栏固定在顶部，子页签（知识地层）与「今日」操作栏钉在其下方，滚动时始终可见
- 周复盘「未完成事项」去重：带 #to-agent 的速记不再同时出现在「速记」和「Agent 任务」两处
- 修复「节律矩阵/活跃时段」「年轮/指纹/月相」页签点击失效：改用内部容器插入 SVG，避免 innerHTML += 冲掉按钮事件

## [0.9.5] - 2026-11-20

### 改进
- 知识地层分页化：顶部胶囊改为真正的页签，一次只显示一个模块（脉冲概览/热力图/写作趋势/投入分布/年度画像/本周复盘），不再是长页面跳转

### 修复
- 锚点/快捷跳转改回浏览器原生 scrollIntoView + CSS scroll-margin，修复「有的跳有的不跳」；用户主动滚动时取消排队中的滚动恢复，避免互相打断

## [0.9.4] - 2026-11-20

### 修复
- 「查看今日任务」「记一条速记」改用带偏移的平滑滚动并阻止 focus 自动跳屏，不再硬跳

### 修复
- 锚点跳转按吸顶导航高度留偏移，避免目标标题被导航条盖住造成的视觉跳动

## [0.9.3] - 2026-11-20

### 修复
- 操作后整页重绘导致的滚动抖动：重绘时保存/延迟恢复滚动位置，并在同一页签的软刷新中关闭卡片入场动画

### 改进
- 新增 `npm run release:prepare -- X.Y.Z`：自动定稿 CHANGELOG 版本标题并更新 package.json 版本源；CI 打 tag 时也会自动执行

## [0.9.2] - 2026-11-20

### 修复
- Agent 变更审查「保留当前并关闭」现在会记录审查决定（kept），该变更从待审列表移除；「采用备份 / 恢复」记录为 reverted
- 变更审查只列出 POST 写操作；GET 只读调用（如 graph）不再出现在待审列表

### 新增
- MCP 一键卸载：设置页每个已配置客户端加「卸载」按钮，并提供「打开卸载向导」；只移除客户端配置与桥接脚本，写前备份 `.bak`，不动笔记和统计数据

### 文档
- README 补充「如何找到 Obsidian 配置目录」与 zip 手工安装步骤，示例路径改为 `<vault>` 通用写法，并说明 BRAT 安装时桥接脚本由一键配置自动落盘

### 改进
- 新增安装整包 `dist/sediment/`：包含 main.js、manifest.json、styles.css、mcp-server/index.mjs 与安装说明；Release 自动附加 `sediment-vX.Y.Z.zip`，下载解压即可复制

### 改进
- 版本号统一到 `package.json` 单一源：`version-bump.mjs` 在构建时同步 lockfile、manifest、versions、MCP bridge 和 README 徽章；发版只改一处

## [0.9.1] - 2026-11-20

### 改进
- Agent 变更 Diff 重做：LCS 逐行标记增删、双栏滚动联动、变化行数统计，可在弹窗内「采用备份（撤销）」或「保留当前」
- AI 沉淀审核：显示当前工作模式，新增「查看原文」只读预览，按钮含义明确
- 单测增至 41 例（逐行 Diff、幂等键、审计脱敏、400 天批量数据规范化）
- 纯函数性能基准 `npm run test:bench`：1k/10k/100k 天贡献计算的耗时与堆内存量化
- Agent 安全辅助：幂等键 `idempotencyKey`、审计路径脱敏 `redactAuditPath`、敏感串替换 `redactSecrets`；审计日志落盘前脱敏查询串
- 知识页摘要优先 + 详细图表折叠开关；人机双色热力图移入知识页
- 周复盘重排为「线索—成果—行动—归档—详细数据」
- 速记侧栏「全部 + 更多」次级入口，回顾/漫步/标签/沉淀收进更多菜单
- 统一搜索入口：`search_notes` 同时检索笔记、速记、工作日志和草稿，并标注来源类型
- 首次使用轻量上下文提示，可关闭
- Agent API 版本声明：`AGENT_API_VERSION = 1`，`/health` 返回 `agentApiVersion`，README 写明兼容策略
- 诊断日志：记录迁移、安全拒绝、慢查询与存储事件，命令「查看诊断日志」可查看
- 组件命名统一：所有 `kp-*` 前缀改为 `sd-*`，构建与 41 例单测通过

## [0.9.0] - 2026-11-20

### 新增
- 今日页增加速记、今日任务和开始专注快捷操作；窄屏改为纵向布局。
- 设置新增 Agent 工作模式：只读、草稿、确认后写入、自动执行。
- 速记卡片显示未处理、已委派 Agent、已沉淀或已归档状态。
- 快速速记支持草稿恢复、保存中、保存成功和保存失败反馈。

### 改进
- MCP 工具由分散的细粒度能力收敛为任务型入口；新增只读聚合 `get_workspace_state`，旧工具名已删除，不再保留兼容入口。
- Agent 页优先展示草稿、任务、变更审查和工作日志，连接诊断与统计移至次级位置。
- 待办卡片可直接完成本地任务，也可认领或完成 Agent 任务。
- 知识概览投入时间由真实活跃分钟与专注分钟计算，不再固定显示占位数据。
- 看板页签、速记页签补充可访问性状态；窄屏页签可横向滚动。
- 知识日志与沉淀写入统一受 Agent 操作权限和目录限制约束。
- README 更新 0.9.0、12 个公开 MCP 工具入口、手动安装文件和测试命令。

### 修复
- 草稿合并、驳回和快照恢复增加确认及明确反馈。
- 确保数据文档、设置说明和实际界面能力一致。

## [0.8.8] - 2026-11-20

### 新增
- 发布流水线新增完整回归测试、版本一致性校验和脱敏缺陷反馈模板。
- 设置新增精简、标准、完整布局密度，以及减少动态效果选项。
- 检索结果增加精确匹配与本地 TF-IDF 语义匹配说明。

### 改进
- 未知数据版本加载时暂停写入并保留恢复副本；初始化、负值与异常字段增加规范化。
- Agent HTTP 写入收紧模式校验，补充路径穿越、系统目录、非法 JSON 和必填参数保护。
- 文件修改事件增加去抖，卸载时清理定时器，语义索引合并并发重建。
- 速记、工作日志、快照与工具调用等持久数据增加保留上限。
- 修正 TypeScript 配置中的已移除 `baseUrl` 和 `node10` 模块解析选项。

### 修复
- 完善升级、卸载、恢复和本地 Agent 权限说明。
- 发布校验覆盖 package.json、manifest、MCP bridge、CHANGELOG 与发布产物一致性。

## [0.8.7] - 2026-11-20

### 修复
- 一键配置 Agent 不再写出不存在的桥接路径：库内缺 `mcp-server/index.mjs` 时用构建时嵌入的源码自动落盘（Obsidian 只安装三件套，此前新装用户必踩 MCP 进程退出码 1）
- MCP 桥接 `serverInfo` 版本随插件版本同步（version-bump 联动），不再硬编码旧版本

### 改进
- 发布包新增 `mcp-server/index.mjs`，手动安装可直接取用桥接脚本
- 单测新增 2 例：桥接版本一致性、缺失自动落盘＋initialize 握手（共 29 例）

## [0.8.6] - 2026-11-20

### 改进
- 知识地层精简：13 张卡片合并为 7 张，消除同一数据的重复可视化
  - 年轮 / 知识指纹 / 月相日历合并为「年度画像」分段切换卡（默认年轮）
  - 移除装饰性地平线卡（信息已被热力图与趋势覆盖）
  - 写作来源并入「写作与时间趋势」第 4 个 tab；活跃时段并入节律矩阵卡切换
  - 月报海报从常驻卡片改为页脚「月报」按钮弹窗，导出 PNG 保留

## [0.8.5] - 2026-11-19

### 修复
- 统计口径：Agent 经 API 写入的内容不再重复计入人类写作指标（来源标记 + 抑制窗口），只计 `aiWordsAdded`
- 笔记归属日期优先读 frontmatter 的 `created` / `date`，导入的旧笔记能归到正确的日子
- 贡献分按可配权重计算并支持单日封顶，提供全量重算与全库历史重建命令

### 新增
- 速记支持编辑 / 删除 / 归档，并与日记 Callout 双写同步
- 笔记健康度检查（孤儿 / 断链 / 久未更新），可一键转为 `#to-agent` 任务
- 数据导出 CSV / JSON，默认脱敏（不含速记正文、文件路径与任何令牌），需显式勾选才包含
- 番茄钟状态持久化与会话日志
- 图表参照线（均值 / 目标）、同页刷新保留滚动位置、每页主色与卡片材质、热力图方向键导航
- 界面语言切换（跟随系统 / 中文 / English），覆盖命令、设置、速记、看板与弹窗
- 纯函数单元测试框架（Node 内置 `node:test` + fake obsidian，无新增依赖）：`npm run test:unit`，`npm test` 串联单测与 MCP 冒烟

## [0.8.4] - 2026-11-19

### 改进
- 数据不足 14 天时概览与趋势图默认聚焦最近 14 天；折线加面积渐变、非零散点与峰值气泡
- 年轮补全三层环形底轨、12 月刻度与年份水印，射线设最小长度
- 地平线增加远景山脊与水波光影
- 三张折线图合并为「写作与时间趋势」分段控件，知识地层加吸顶锚点导航
- 投入去向改为排名进度条（显示完整路径、占比与展开）
- 节律矩阵默认仅显示活跃日期，空行压缩为 4px
- 今天卡片加目标达成率圆环，Agent 动态行尾显示目标文件名，变更审查加操作类型徽章

### 新增
- Agent 权限：系统目录（Obsidian 配置目录、`.git/`）硬编码拦截；可选白名单模式、按操作（读/建/Patch/覆盖/删除）开关；修改前快照开关
- `patch_note` 新增 `operation`（append/prepend/replace/update_frontmatter）、`dryRun` Diff 预览、`expectedMtime` 乐观锁、`diffSummary`、`createdHeading`
- `replace_block` 多处匹配返回 `AMBIGUOUS_MATCH`；标题不存在时自动创建
- 新增 MCP 工具 `list_agent_changes` / `revert_agent_change` 与对应 HTTP 接口，Agent 可自查变更并回滚

## [0.8.3] - 2026-11-19

### 新增
- data.json 自动备份到库内普通文件夹（默认 `sediment-backup/`），按份数保留；新增「备份统计数据到库内」命令
- Style Settings 适配：可可视化调节卡片圆角、内边距、正文字号、热力图格子尺寸
- 代码块嵌入：```sediment-heatmap``` 与 ```sediment-today``` 可写进 Home.md
- 热力图富 Tooltip（当天笔记标题与速记摘要）、最长连续天数徽章
- 速记卡片 hover 操作栏（复制 / 分享图 / 转 Agent）、双击入口预留
- 速记分享卡与「今日战报」PNG 导出（极简 / 票据 / 水墨三模板）
- Agent 变更审查：最近变更列表、备份 Diff 并排对比、一键恢复

### 修复
- 待办标题过长时不再撑破卡片，改为省略号截断
- 今日页 bento 卡片等高对齐；Agent 动态与工作日志改为单列信息流，不再挤成多列窄条
- 速记侧栏沉淀列表标题左对齐并去掉默认按钮白底方块，元信息更紧凑

## [0.8.2] - 2026-11-19

### 改进
- 结构性美化：今日脉冲改为 bento 网格（今日/速记/待办/Agent 动态错落排布），横幅加天空渐变、云雾、光晕与颗粒质感，侧栏标签与输入区统一为胶囊分段控件与内嵌面板，主要卡片采用双层内嵌质感
- 看板视觉升级：等宽数字、更清晰的标题层级、列表两栏对齐与悬停反馈、空状态重做、卡片错落入场动画
- `#to-agent` 速记记住原待办的 `sourcePath` / `sourceLine`，速记卡片和待办模块可一键跳回原复选框并定位行号
- `add_memo` 支持传入来源路径与行号

## [0.8.1] - 2026-11-19

### 新增
- 待办模块：扫描 vault 原生 `- [ ]` 待办，分今日 / 遗留 / Agent 三类展示
- MCP 工具 `list_tasks` / `complete_task` / `delegate_task` / `snapshot_tasks`（31 个工具）
- 命令「记录今日遗留待办到日记」，按需写入，不默认改笔记

### 改进
- 沉淀列表视觉：去掉标题日期前缀、分类徽章与计数、目录/标签元信息、悬停高亮

## [0.8.0] - 2026-11-19

### 新增
- 本地语义搜索 `semantic_search`：TF-IDF 向量 + 中文双字切分 + 轻量同义词扩展，按意义检索笔记，不联网、不下载模型
- 索引常驻内存，vault 变化时自动失效重建，并遵守文件夹/标签黑名单
- AGENTS.md 工作流补充语义探索步骤

## [0.7.0] - 2026-11-19

### 新增
- 设置页「一键配置智能体客户端」：自动探测 OpenCode / Qoder / Claude Desktop / Cursor / Cline / Gemini CLI / Windsurf 等配置文件
- 选择客户端后一键写入 MCP 配置（自动备份原文件、保留已有配置、复用已存在的桥接路径）
- 「复制配置 JSON」按钮，便于手动粘贴

## [0.6.0] - 2026-11-19

### 新增
- P2 UI：三段式主看板（今日脉冲 / 知识地层 / 智能体工坊），知识复盘移入知识地层
- 智能体工坊：连接与调用状态、AI 草稿审核流（采纳 / 合并到关联笔记 / 驳回删除）、工作日志列表
- 人机双色热力图：按 `aiWordsAdded` 占比用渐变区分人类编辑与 AI 沉淀
- 今日脉冲页新增快速速记框与「今日 Agent 动态」
- 速记侧栏新增「与当前笔记相关」区块，随打开的文件自动更新

## [0.5.1] - 2026-11-19

### 修复
- `get_active_context` 在主区打开看板/图谱时回退到最近一个 Markdown 标签页，不再返回空结果

## [0.5.0] - 2026-11-19

### 新增
- P1 精准写入：`patch_note`（按标题/文本片段局部修改、`vault.process` 原子写入、写前自动备份、`ifMatch` 版本校验）与 `update_frontmatter`
- `#to-agent` 任务闭环：`get_daily_context` 返回 `agentTasks`，新增 `claim_agent_task` / `complete_agent_task`，状态从 `#to-agent` → `#agent-in-progress` → `#agent-done`
- 在 vault 根目录写入 `AGENTS.md` 三阶段协作协议（开工对齐 / 精准读写 / 收工沉淀）
- MCP 工具增至 26 个

## [0.4.0] - 2026-11-19

### 新增
- P0 工具层：`get_active_context`（当前笔记/选中文本/光标段落）、`get_note_metadata`（只读元数据省 Token）、`get_graph_neighbors`（出链/反链/同标签）、`get_tool_activity`（调用统计）
- 新增文件夹/标签黑名单，Agent 的读写与搜索全部受控
- Agent 写入的内容单独计入 `aiWordsAdded`，为后续人机双色热力图打基础
- MCP/HTTP 调用审计日志（限 500 条），并记录客户端名 `AGENT_NAME`
- AI 沉淀笔记默认带 `sediment_status: draft`

## [0.3.4] - 2026-11-19

### 新增
- 增量变更记录：新增 `CHANGELOG.md`，按版本分组记录新增 / 变更 / 修复
- 构建时自动同步到插件内，看板页脚「更新记录」和命令「查看更新记录」可随时查看
- 升级后自动提示新版本号
- GitHub Release 正文从对应版本的 CHANGELOG 章节自动生成，发布页与插件内说明一致

## [0.3.3] - 2026-11-19

### 修复
- Agent 通过 MCP 写入笔记后，看板与速记面板 400ms 内自动刷新，且不清空正在输入的文字
- 监听 create / modify / delete / rename 事件，覆盖知识库、工作日志与日记目录

## [0.3.2] - 2026-11-19

### 修复
- 速记面板「全部」页签下的沉淀列表改为显示全部笔记，不再只显示 5 条

## [0.3.1] - 2026-11-19

### 新增
- 速记面板「全部」页签下方直接显示「知识沉淀」小区块，不用切页签即可看到，带「全部」跳转按钮

## [0.3.0] - 2026-11-19

### 新增
- 沉淀页签按分类分组显示（技术 / 方法 / 工作日志）
- 智能分类：Agent 不传 category 时根据标题、标签、正文关键词自动推断；也可传任意自定义分类名
- 新增 MCP 工具 `list_categories`

## [0.2.9] - 2026-11-19

### 新增
- 知识库分类：默认「技术 / 项目 / 方法 / 灵感 / 复盘」，沉淀时按分类建子目录
- 知识笔记与工作日志的版式美化：frontmatter、速览 Callout、正文、关联来源、沉淀信息
- 已有 7 篇笔记按分类重新排版归位

## [0.2.8] - 2026-11-19

### 变更
- 「知识沉淀」从看板底部移到速记面板，作为第五个页签

## [0.2.7] - 2026-11-19

### 新增
- 看板底部列出 Agent 写入的知识笔记与工作日志，可点击打开

## [0.2.6] - 2026-11-19

### 修复
- Obsidian 重启时为已有文件补发 create 事件，旧版会误算成新建笔记（22 篇 / 5512 字 / 121 分）

## [0.2.5] - 2026-11-19

### 修复
- MCP 桥接的 GET 工具参数未拼进 URL，导致搜索无结果、读笔记报「路径不能为空」

## [0.2.4] - 2026-11-19

### 修复
- MCP 桥接在 Node 16 下报 `fetch is not defined`，改用 node:http

## [0.2.3] - 2026-11-19

### 新增
- 内置番茄钟（25/5/15 分钟），状态栏倒计时，完成记入 focusMinutes，Agent 也可通过 MCP 控制
- 新增 `get_pomodoro` / `control_pomodoro`

### 修复
- 地平线重做为山脊 + 湖面倒影 + 日月 + 季节树 + 专注时帆船
- 页脚版本号改为动态读取 manifest

## [0.2.2] - 2026-11-19

### 修复
- 知识复盘从原始 Markdown 改为渲染预览，并加复制按钮

## [0.2.1] - 2026-11-19

### 新增
- 速记：粘贴图片自动入库、每日回顾（去年今日 / 上月今日）、本地相似度漫步、标签树

## [0.2.0] - 2026-11-19

### 新增
- 数据分析页：写作柱状图、写作变化折线、时间投入、写作来源、投入去向、活跃时段、投入节律矩阵
- 年度画像：年轮、知识指纹、月相日历、知识地层、月报海报 PNG 导出
- 三种画风（像素湖面 / 水墨山水 / 像素城市）与随时段移动的日月横幅

## [0.1.3] - 2026-11-19

### 修复
- 旧版残留在侧栏的看板标签被复用导致一直窄屏，改为强制在主区新开标签页

## [0.1.2] - 2026-11-19

### 新增
- 完整主视图：通栏横幅、今天卡片、概览卡 + SVG 趋势、53 周热力图、地平线、四个页签

## [0.1.1] - 2026-11-19

### 修复
- 看板改到主编辑区打开，速记留在右侧栏

## [0.1.0] - 2026-11-19

### 新增
- 首个版本：热力图看板、写作统计、flomo 式速记、周复盘
- 本地 HTTP API + MCP 桥接，Agent 可读写知识库
- 工作日志与知识笔记沉淀，Agent 产出计入统计
