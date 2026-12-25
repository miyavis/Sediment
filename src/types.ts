import type { AgentTaskRecord, TaskGuard } from "./agent/task-state";
/** 数据模型与默认配置。 */

export type MetricKey =
  | "contribution"
  | "wordsAdded"
  | "edits"
  | "notesCreated"
  | "tasksCompleted"
  | "focusMinutes";

export interface DayRecord {
  /** 自己输入的词数（中文按字计，英文按词计） */
  wordsAdded: number;
  /** 删除的词数 */
  wordsRemoved: number;
  /** 有效编辑会话数 */
  edits: number;
  /** 新建且有内容笔记数 */
  notesCreated: number;
  /** 新增勾选的待办数 */
  tasksCompleted: number;
  /** 专注分钟（预留给专注插件联动） */
  focusMinutes: number;
  /** 由上面各项加权算出的综合得分 */
  contribution: number;
  /** 按小时统计的新增词数（0-23） */
  hourlyWords: number[];
  /** 大段捕获（粘贴）词数 */
  capturedWords: number;
  /** 按目录统计的新增词数 */
  folderWords: Record<string, number>;
  /** 交互活跃分钟（按 5 分钟桶估算） */
  activeMinutes: number;
  /** 由 Agent API 写入的新增词数（地层剖面的 AI 沉积层） */
  aiWordsAdded: number;
}

/** 一次 MCP/HTTP 工具调用的审计记录 */
export interface ToolCallRecord {
  time: string;
  tool: string;
  agent: string;
  path: string;
  /** 变更审查键：默认 time|path，同毫秒同路径的后续调用追加 #n；旧数据缺失时回退 */
  reviewKey?: string;
  /** confirm 档挂起中、尚未落盘；不计入变更审查，驳回后移除 */
  held?: boolean;
  /** 关联的待审写入 id，用于采纳/驳回时结算这条调用 */
  pendingId?: string;
}

/** 单客户端调用聚合：不受 toolCalls 500 条上限影响，用于看板的长窗口口径。 */
export interface AgentUsageStat {
  /** 自该字段启用以来的累计调用数 */
  total: number;
  /** 最近一次调用时间（ISO） */
  lastAt: string;
  /** 最近一次调用的工具名 */
  lastTool: string;
  /** epoch 小时 -> 调用数，仅保留最近 25 小时 */
  hours: Record<string, number>;
  /** 本地日期 -> 调用数，仅保留最近 8 天 */
  days: Record<string, number>;
}

export type AgentUsageMap = Record<string, AgentUsageStat>;

/** 真实环境诊断记录 */
export interface DiagnosticRecord {
  time: string;
  category: "migration" | "security" | "performance" | "storage";
  message: string;
  detail?: string;
}

/** 审批决定：旧数据为字符串，新数据带时间戳 */
export type ReviewDecision = "kept" | "reverted";
export interface ReviewDecisionRecord {
  decision: ReviewDecision;
  time: string;
}
export type ReviewChangeValue = ReviewDecision | ReviewDecisionRecord;

/** 一次 confirm 待审写入的人工审批决定（采纳/驳回）；写入 data.json 后保留在审计时间线，最多留最近 500 条。 */
export interface WriteDecisionRecord {
  taskId?: string;
  taskRevision?: number;
  taskCommandId?: string;
  changeSetId?: string;
  rationale?: string;
  id: string;
  time: string;
  /** 对应 pendingWrite / toolCall 的关联 id */
  pendingId: string;
  decision: "approved" | "rejected" | "stale";
  tool: string;
  agent: string;
  path: string;
  reason?: string;
  /** 审批时目标的原文哈希；恢复类决定同样记录 */
  beforeHash?: string;
  /** 落盘/恢复后的内容哈希 */
  afterHash?: string;
  /** 关联快照 id：采纳时的回滚点，或恢复时采用的源快照 */
  snapshotId?: string;
  /** 采纳时预览被截断（超过 256KB）：落盘的是完整内容，审计需能回看这一事实 */
  previewTruncated?: boolean;
}

/** 修改前的全文快照记录 */
export interface SnapshotRecord {
  id: string;
  path: string;
  time: string;
  tool: string;
  agent: string;
  /** 创建时笔记内容为空。空文件本身无法区分「本来就是空的」与「被截断」，靠此标记放行恢复。 */
  empty?: boolean;
}

/**
 * confirm 工作模式下被挂起、等待人工审查的 Agent 写入。
 * request 保存原请求，采纳时按原路径重放真正的落盘函数；
 * before/after 仅用于 DiffModal 预览（条目式写入的 after 为摘要文本）。
 */
export interface PendingWriteRecord {
  taskGuard?: TaskGuard;
  transactionState?: "pending" | "applying" | "failed";
  expectedAfterHash?: string;
  failureReason?: string;
  changeSetId?: string;
  rationale?: string;
  id: string;
  /** 挂起时刻（ISO） */
  time: string;
  /** 逻辑工具名，如 write_note / patch_note / add_knowledge */
  tool: string;
  agent: string;
  /** 目标文件路径（库内相对路径） */
  path: string;
  /** 采纳重放所需的原请求 */
  request: { kind: string; args: Record<string, unknown> };
  /** 预览：挂起时的目标内容（新建或条目式写入为空串） */
  before: string;
  /** 挂起时 before 的 SHA-256；采纳前复验，防止「批准 A、落盘 B」 */
  beforeHash?: string;
  /** true=新建类（挂起时目标必须不存在）；缺省/false=条目式写入（before 空不代表新建） */
  expectAbsent?: boolean;
  /** 预览：采纳后的内容或操作摘要 */
  after: string;
  /** before 超过预览上限被截断（仅影响预览与存储体积，不影响重放落盘） */
  beforeTruncated?: boolean;
  /** after 超过预览上限被截断（write_note 的 after 是重放载荷，永不截断） */
  afterTruncated?: boolean;
  /** 目标在挂起后被删除/移动（启动对账或事件标记），只能驳回重发 */
  stale?: boolean;
  /** 来源：文件桥导入的待审写入（MCP/HTTP 无此字段） */
  source?: "bridge";
  /** 文件桥提案 id（与 decisions/<id>.json 同名） */
  proposalId?: string;
}

export interface MemoRecord {
  vaultPath?: string;
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  text: string;
  tags: string[];
  converted: boolean;
  /** 归档后不在默认列表与积压统计中出现，日记 Callout 保留作为历史 */
  archived?: boolean;
  /** 任务完成时关联的产出笔记路径 */
  resultPath?: string;
  /** 由原生待办转来时，记录原始复选框所在的笔记与行号 */
  sourcePath?: string;
  sourceLine?: number;
  /** 速记框 #todo 前缀转成待办时的回执：不入库、不进速记列表，仅供调用方清空输入 */
  isTask?: true;
}

/** Agent 一次工作会话的沉淀记录。 */
export interface WorkLogRecord {
  vaultPath?: string;
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  agent: string; // opencode / qoder / ...
  task: string;
  summary: string;
  decisions: string;
  files: string[];
  learnings: string;
  openQuestions: string;
  tags: string[];
}

export interface SedimentSettings {
  /** 界面语言：auto 跟随 Obsidian，zh / en 强制 */
  language: "auto" | "zh" | "en";
  /** 速记写入的目录，留空表示库根目录 */
  dailyNoteFolder: string;
  /** 日记文件名格式，支持 YYYY / MM / DD */
  dailyNoteFormat: string;
  /** 速记段落标题 */
  memoHeading: string;
  /** 0 = 周日，1 = 周一 */
  weekStart: 0 | 1;
  /** 热力图默认指标 */
  heatmapMetric: MetricKey;
  /** 是否统计有效编辑会话 */
  trackEdits: boolean;
  /** 周复盘归档目录 */
  reviewFolder: string;
  /** Agent 工作日志目录 */
  workLogFolder: string;
  /** Agent 沉淀的知识笔记目录 */
  knowledgeFolder: string;
  /** 知识库分类（逗号分隔），沉淀时按分类建子目录 */
  knowledgeCategories: string;
  /** 上次提示过的版本号，用于升级时展示增量更新记录 */
  lastSeenVersion: string;
  /** Agent 禁止访问的文件夹（逗号分隔） */
  deniedFolders: string;
  /** Agent 禁止访问的标签（逗号分隔） */
  deniedTags: string;
  /** 访问模式：全库 / 仅白名单目录 */
  agentAccessMode: "allow-all" | "allowlist";
  /** 白名单目录（逗号分隔，allowlist 模式生效） */
  agentAllowedFolders: string;
  /** 允许的操作 */
  agentAllowRead: boolean;
  agentAllowCreate: boolean;
  agentAllowPatch: boolean;
  agentAllowOverwrite: boolean;
  agentAllowDelete: boolean;
  /** 修改前是否自动存快照 */
  enableAuditSnapshot: boolean;
  /** 调用流水保留条数（超出先归档再清理，0/非法值回退默认） */
  retentionCalls: number;
  /** 快照索引保留份数（超出先归档索引元数据再清理） */
  retentionSnapshots: number;
  /** 速记保留条数（速记已双写日记，超出先归档再清理） */
  retentionMemos: number;
  /** 被保留上限挤出的审计记录是否先归档到库内 JSONL 再清理 */
  auditAutoArchive: boolean;
  /** 审计归档目录（库内相对路径，按月分文件） */
  archiveFolder: string;
  /** 是否定期把 data.json 备份到库内普通文件夹 */
  backupEnabled: boolean;
  /** 备份目录（库内相对路径） */
  backupFolder: string;
  /** 保留的备份份数 */
  backupKeep: number;
  /** 看板画风：像素湖面 / 水墨山水 / 像素城市 */
  artStyle: "lake" | "ink" | "city";
  /** 界面密度 */
  layoutDensity: "compact" | "standard" | "full";
  /** 减少装饰动画和状态过渡 */
  reducedMotion: boolean;
  /** 是否已关闭首次使用上下文提示 */
  hintsDismissed: boolean;
  /** 是否已关闭看板顶部的上手引导（空库引导卡） */
  onboardingDismissed: boolean;
  /** 是否已关闭设置页的「首次使用检查」；与看板引导各自独立 */
  settingsOnboardingDismissed: boolean;
  /** 是否记录诊断日志 */
  diagnosticsEnabled: boolean;
  /** Agent 权限工作模式 */
  profile: import("./modules").Profile;
  customModules: string;
  agentReviewFolders: string;
  agentAutoCreateFolder: string;
  agentReviewOverwrites: boolean;
  agentWorkMode: "readonly" | "draft" | "confirm" | "auto";
  /** 每天写作目标字数，0 表示关闭 */
  dailyWordGoal: number;
  /** 单日贡献分封顶，0 表示不封顶 */
  contributionDailyCap: number;
  /** 单次写入计入统计的词数上限（防大段粘贴刷分），0 表示不封顶 */
  wordsPerWriteCap: number;
  /** 贡献公式权重：新建笔记每篇得分 */
  weightNotesCreated: number;
  /** 贡献公式权重：编辑会话每次得分 */
  weightEdits: number;
  /** 贡献公式权重：完成任务每条得分 */
  weightTasks: number;
  /** 贡献公式权重：每多少新增词得 1 分 */
  wordsPerPoint: number;
  /** 贡献公式权重：每多少专注分钟得 1 分 */
  focusMinutesPerPoint: number;
  /** 是否开启 127.0.0.1 上的 Agent HTTP API */
  agentServerEnabled: boolean;
  /** Agent HTTP API 端口 */
  agentServerPort: number;
  /** 语义检索引擎：tfidf 纯本地；embedding 需本机 Ollama（可选增强） */
  semanticEngine: "tfidf" | "embedding";
  /** Ollama 端点，仅本机回环 */
  embeddingEndpoint: string;
  /** Embedding 模型名（需先 ollama pull） */
  embeddingModel: string;
  /** 文件桥：非 MCP 智能体通过插件目录提交写提案（实验，默认关闭） */
  fileBridgeEnabled: boolean;
  /** 实验性装饰功能：月相日历，默认关闭 */
  showMoonPhase: boolean;
  /** 实验性功能：速记"漫步"，默认关闭 */
  showMemoWander: boolean;
  /** 实验性功能：月报海报导出，默认关闭 */
  showPoster: boolean;
  /** 实验性功能：多画风切换，默认关闭（固定像素湖面） */
  multiArtStyle: boolean;
  /** 设置页详略：simple 只显示审计核心，all 显示全部 */
  settingsDetail: "simple" | "all";
  /** 是否启用专注时长采集（番茄钟），关闭后地层专注层为 0 */
  focusTrackingEnabled: boolean;
  /** Agent HTTP API / MCP 访问令牌 */
  agentServerToken: string;
  /** 允许 obsidian://sediment?action=memo 从外部写入速记；默认关闭 */
  enableProtocolMemo: boolean;
}

/** 一次专注会话记录（番茄钟完成时写入，实测口径）。 */
export interface FocusSessionRecord {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm 完成时刻
  mode: "focus" | "short" | "long";
  minutes: number;
  /** measured = 番茄钟实测；estimated = 估算 */
  source: "measured" | "estimated";
}

/** 番茄钟持久化状态：运行中按 startedAt/startRemaining 时间戳推算剩余时间。 */
export interface PersistedPomodoro {
  mode: "focus" | "short" | "long";
  remaining: number;
  running: boolean;
  completed: number;
  savedAt: number;
  /** 本段运行的起点（epoch ms）；暂停时为 null。旧数据可能缺失，回退 savedAt。 */
  startedAt?: number | null;
  /** 本段运行开始时的剩余秒数，配合 startedAt 做无漂移换算。 */
  startRemaining?: number;
  /** 写入方实例标识，用于多开 Obsidian 时的单实例检测。 */
  instanceId?: string;
  /** 最近一次心跳时间（epoch ms），心跳新鲜视为另一实例存活。 */
  heartbeatAt?: number;
}

/** 一次旧版目录迁移的持久记录，用于「撤销迁移」。 */
export interface FolderMigrationRecord {
  /** 迁移完成的 ISO 时间 */
  at: string;
  /** 实际完成迁移（含目标不存在、仅改设置）的目录：from → to */
  items: Array<{ key: string; from: string; to: string }>;
  /** 迁移时若自动改写了核心日记插件路径，记录其旧值（含空串）；未改动为 undefined */
  dailyNotesFolderBefore?: string;
}

export interface AgentRequestReceipt {
  scope: string;
  fingerprint: string;
  path?: string;
  state: "applying" | "completed" | "failed";
  expiresAt: number;
  status?: number;
  body?: string;
}

export interface SedimentData {
  agentTasks?: AgentTaskRecord[];
  requestReceipts?: AgentRequestReceipt[];
  version: number;
  days: Record<string, DayRecord>;
  memos: MemoRecord[];
  workLogs: WorkLogRecord[];
  toolCalls: ToolCallRecord[];
  /** 按客户端的调用聚合；旧数据缺失时由 toolCalls 重建 */
  agentUsage: AgentUsageMap;
  snapshots: SnapshotRecord[];
  /** 已审查的 Agent 变更：key -> 决定（旧数据为字符串，新数据带时间戳） */
  reviewedChanges: Record<string, ReviewChangeValue>;
  /** confirm 模式下挂起待审的 Agent 写入，采纳/驳回后移除；重启后保留 */
  pendingWrites: PendingWriteRecord[];
  /** 待审写入的人工审批决定（采纳/驳回/失效），供时间线审计；只保留最近 500 条 */
  writeDecisions: WriteDecisionRecord[];
  diagnostics: DiagnosticRecord[];
  /** 已计过编辑会话的 日期→文件路径 列表，重启后不重复计分 */
  editSessions: Record<string, string[]>;
  /** 旧版目录迁移记录，供「撤销迁移」使用；从未迁移或已撤销时为 null */
  folderMigration: FolderMigrationRecord | null;
  /** 专注会话日志（实测），最多保留 500 条 */
  focusSessions: FocusSessionRecord[];
  /** 番茄钟状态，退出/重启不丢 */
  pomodoro: PersistedPomodoro | null;
  settings: SedimentSettings;
}

export interface MetricDef {
  key: MetricKey;
  label: string;
  hint: string;
}

export const METRICS: MetricDef[] = [
  { key: "contribution", label: "贡献分", hint: "综合加权得分（可在设置中调整权重与单日封顶）" },
  { key: "wordsAdded", label: "新增词数", hint: "正文新增词数（含大段粘贴，单次写入有上限）" },
  { key: "edits", label: "编辑会话", hint: "有效编辑次数" },
  { key: "notesCreated", label: "新建笔记", hint: "当天有内容的新笔记" },
  { key: "tasksCompleted", label: "完成任务", hint: "新增勾选的待办" },
  { key: "focusMinutes", label: "专注分钟", hint: "内置专注计时实际完成的时长（休息不计）" },
];

export const DEFAULT_SETTINGS: SedimentSettings = {
  language: "auto",
  dailyNoteFolder: "Sediment/daily",
  dailyNoteFormat: "YYYY-MM-DD",
  memoHeading: "## 速记",
  weekStart: 1,
  heatmapMetric: "contribution",
  trackEdits: true,
  reviewFolder: "Sediment/reviews",
  workLogFolder: "Sediment/agent-logs",
  knowledgeFolder: "Sediment/knowledge",
  knowledgeCategories: "技术,项目,方法,灵感,复盘",
  lastSeenVersion: "",
  deniedFolders: "",
  deniedTags: "",
  agentAccessMode: "allow-all",
  agentAllowedFolders: "",
  agentAllowRead: true,
  agentAllowCreate: true,
  agentAllowPatch: true,
  // 最严默认：全量覆盖须显式开启；关闭时 Agent 只能用 patch_note 局部修改。
  // 切换工作模式不会改动该开关；它只在 confirm/auto 档且显式开启时生效。
  agentAllowOverwrite: false,
  agentAllowDelete: false,
  enableAuditSnapshot: true,
  retentionCalls: 500,
  retentionSnapshots: 200,
  retentionMemos: 2000,
  auditAutoArchive: true,
  archiveFolder: "Sediment/archives",
  backupEnabled: true,
  backupFolder: "Sediment/backups",
  backupKeep: 10,
  artStyle: "lake",
  layoutDensity: "standard",
  reducedMotion: false,
  hintsDismissed: false,
  onboardingDismissed: false,
  settingsOnboardingDismissed: false,
  diagnosticsEnabled: true,
  profile: "simple",
  customModules: "",
  agentReviewFolders: "",
  agentAutoCreateFolder: "",
  agentReviewOverwrites: false,
  agentWorkMode: "confirm",
  dailyWordGoal: 1000,
  contributionDailyCap: 120,
  wordsPerWriteCap: 4000,
  weightNotesCreated: 2,
  weightEdits: 1,
  weightTasks: 1,
  wordsPerPoint: 100,
  focusMinutesPerPoint: 25,
  agentServerEnabled: false,
  agentServerPort: 27123,
  semanticEngine: "tfidf",
  embeddingEndpoint: "http://127.0.0.1:11434",
  embeddingModel: "bge-m3",
  fileBridgeEnabled: false,
  showMoonPhase: false,
  showMemoWander: false,
  showPoster: false,
  multiArtStyle: false,
  settingsDetail: "simple",
  focusTrackingEnabled: true,
  agentServerToken: "",
  enableProtocolMemo: false,
};

export function createEmptyDay(): DayRecord {
  return {
    wordsAdded: 0,
    wordsRemoved: 0,
    edits: 0,
    notesCreated: 0,
    tasksCompleted: 0,
    focusMinutes: 0,
    contribution: 0,
    hourlyWords: Array.from({ length: 24 }, () => 0),
    capturedWords: 0,
    folderWords: {},
    activeMinutes: 0,
    aiWordsAdded: 0,
  };
}

/**
 * 透明公开的贡献公式（权重与封顶可在设置中调整）：
 * 新建笔记×wN + 编辑会话×wE + 完成任务×wT + floor(新增词数/每分词数) + floor(专注分钟/每分时长)，
 * 再按单日封顶截断。默认权重下分项之和严格等于总分。
 */
export function computeContribution(d: DayRecord, settings: SedimentSettings): number {
  const wordsPer = Math.max(1, settings.wordsPerPoint || 100);
  const focusPer = Math.max(1, settings.focusMinutesPerPoint || 25);
  const raw =
    d.notesCreated * (settings.weightNotesCreated ?? 2) +
    d.edits * (settings.weightEdits ?? 1) +
    d.tasksCompleted * (settings.weightTasks ?? 1) +
    Math.floor(d.wordsAdded / wordsPer) +
    Math.floor(d.focusMinutes / focusPer);
  const cap = settings.contributionDailyCap ?? 0;
  return cap > 0 ? Math.min(raw, cap) : raw;
}

/** 活跃天：任一日指标有值即算，避免“写了 90 字但贡献取整为 0”被当成断签。 */
export function isActiveDay(d: DayRecord): boolean {
  return (
    d.wordsAdded > 0 ||
    d.wordsRemoved > 0 ||
    d.edits > 0 ||
    d.notesCreated > 0 ||
    d.tasksCompleted > 0 ||
    d.activeMinutes > 0 ||
    d.focusMinutes > 0
  );
}

export const DEFAULT_DATA: SedimentData = {
  version: 1,
  days: {},
  memos: [],
  workLogs: [],
  toolCalls: [],
  agentUsage: {},
  snapshots: [],
  reviewedChanges: {},
  pendingWrites: [],
  requestReceipts: [],
  writeDecisions: [],
  diagnostics: [],
  editSessions: {},
  folderMigration: null,
  focusSessions: [],
  pomodoro: null,
  settings: DEFAULT_SETTINGS,
};
