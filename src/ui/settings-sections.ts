/** 设置面板分区数据（IA 单一事实源）：标题与归属键在此声明，settings-tab 按此渲染分区标题。
 *  纯数据模块，供单测断言分区顺序与归属，防止 37 项设置再次平铺回灌。 */

export interface SettingsSection {
  id: string;
  /** 中文源串，渲染时走 t()。 */
  title: string;
  /** 归属本区的设置键（SedimentSettings 字段名）；clients 区为按钮组，无设置键。 */
  keys: string[];
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: "basics",
    title: "基础",
    keys: [
      "language",
      "dailyNoteFolder",
      "dailyNoteFormat",
      "memoHeading",
      "weekStart",
      "heatmapMetric",
      "trackEdits",
      "reviewFolder",
      "artStyle",
      "multiArtStyle",
      "showPoster",
      "showMoonPhase",
      "showMemoWander",
      "focusTrackingEnabled",
      "dailyWordGoal",
      "layoutDensity",
      "reducedMotion",
    ],
  },
  {
    id: "agent",
    title: "Agent 权限",
    keys: [
      "agentWorkMode",
      "agentAccessMode",
      "agentAllowedFolders",
      "agentAllowRead",
      "agentAllowCreate",
      "agentAllowPatch",
      "agentAllowOverwrite",
      "enableAuditSnapshot",
      "workLogFolder",
      "knowledgeFolder",
      "knowledgeCategories",
      "deniedFolders",
      "deniedTags",
    ],
  },
  {
    id: "backup",
    title: "数据备份",
    keys: [
      "backupEnabled",
      "backupFolder",
      "backupKeep",
      "auditAutoArchive",
      "retentionCalls",
      "retentionSnapshots",
      "retentionMemos",
      "archiveFolder",
    ],
  },
  {
    id: "stats",
    title: "统计口径（贡献分封顶与权重）",
    keys: [
      "contributionDailyCap",
      "wordsPerWriteCap",
      "weightNotesCreated",
      "weightEdits",
      "weightTasks",
      "wordsPerPoint",
      "focusMinutesPerPoint",
    ],
  },
  {
    id: "search",
    title: "检索增强（可选）",
    keys: ["semanticEngine", "embeddingEndpoint", "embeddingModel"],
  },
  {
    id: "connection",
    title: "Agent 接入（本地 HTTP / MCP）",
    keys: ["agentServerEnabled", "agentServerPort", "agentServerToken", "fileBridgeEnabled", "enableProtocolMemo"],
  },
  {
    id: "clients",
    title: "一键配置智能体客户端",
    keys: [],
  },
];

export function settingsSection(id: string): SettingsSection {
  const section = SETTINGS_SECTIONS.find((item) => item.id === id);
  if (!section) throw new Error(`未知设置分区：${id}`);
  return section;
}

/** 简洁模式展示的分区：首屏保留基础、备份与 Agent 审计核心；统计权重与检索增强留在「全部」。 */
export const SIMPLE_SECTION_IDS: ReadonlySet<string> = new Set([
  "basics",
  "agent",
  "backup",
  "connection",
  "clients",
]);

/** 简洁模式下收起的高级设置项，按稳定的 data-setting-key 匹配（显示名会随语言变化）。 */
export const ADVANCED_SETTING_KEYS: ReadonlySet<string> = new Set([
  "work-log-folder",
  "knowledge-categories",
  "denied-tags",
  "archive-folder",
]);
