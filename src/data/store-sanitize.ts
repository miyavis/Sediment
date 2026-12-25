import { contentHash } from "../utils/hash";
import { migratedTask, validateTaskRecord, type AgentTaskRecord } from "../agent/task-state";
import { FEATURES } from "../modules";
/** store 的纯校验与清洗函数：不依赖 Store 实例，便于单测与复用。 */
import {
  computeContribution,
  createEmptyDay,
  DEFAULT_SETTINGS,
  type AgentUsageMap,
  type AgentRequestReceipt,
  type DayRecord,
  type DiagnosticRecord,
  type FolderMigrationRecord,
  type MemoRecord,
  type PendingWriteRecord,
  type SedimentData,
  type SedimentSettings,
  type SnapshotRecord,
  type ToolCallRecord,
  type WorkLogRecord,
  type WriteDecisionRecord,
} from "../types";
import { rebuildAgentUsage, sanitizeAgentUsage } from "./agent-usage";
import { WORK_MODES } from "../agent/work-mode";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * 写到库内普通目录前剥离凭据：备份/恢复副本会被 Obsidian Sync / iCloud / Git 同步，
 * 不能把 agentServerToken 一起带出去。深拷贝避免影响内存态与正在保存的对象。
 */
export function withoutSecrets<T>(value: T): T {
  if (!isRecord(value)) return value;
  const clone = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  const settings = clone.settings;
  if (isRecord(settings)) delete settings.agentServerToken;
  return clone as T;
}

function isStr(value: unknown): value is string {
  return typeof value === "string";
}

/** 从任意快照里取出令牌，供整段文本兜底脱敏（load 阶段内存态可能还没加载）。 */
export function tokenOf(value: unknown, fallback: string): string {
  if (isRecord(value) && isRecord(value.settings) && isStr(value.settings.agentServerToken)) {
    return value.settings.agentServerToken;
  }
  return fallback;
}

function validMemo(value: unknown): value is MemoRecord {
  if (!isRecord(value)) return false;
  return (
    isStr(value.id) && isStr(value.date) && isStr(value.text) &&
    Array.isArray(value.tags) && value.tags.every(isStr) && typeof value.converted === "boolean"
  );
}

function validWorkLog(value: unknown): value is WorkLogRecord {
  if (!isRecord(value)) return false;
  return isStr(value.id) && isStr(value.date) && isStr(value.time) && isStr(value.agent) && isStr(value.task);
}

function validSnapshot(value: unknown): value is SnapshotRecord {
  if (!isRecord(value)) return false;
  return isStr(value.id) && isStr(value.path) && isStr(value.time);
}

function validToolCall(value: unknown): value is ToolCallRecord {
  if (!isRecord(value)) return false;
  return isStr(value.time) && isStr(value.tool) && isStr(value.agent) && isStr(value.path);
}

function validDiagnostic(value: unknown): value is DiagnosticRecord {
  if (!isRecord(value)) return false;
  return isStr(value.time) && isStr(value.message) && isStr(value.category);
}

function validWriteDecision(value: unknown): value is WriteDecisionRecord {
  if (!isRecord(value)) return false;
  return (
    isStr(value.id) && isStr(value.time) && isStr(value.pendingId) &&
    (value.decision === "approved" || value.decision === "rejected" || value.decision === "stale") &&
    isStr(value.tool) && isStr(value.agent) && isStr(value.path)
  );
}

/** 过滤数组中的畸形元素，避免损坏 data.json 让下游 .includes/.split 抛 TypeError。 */
function onlyValid<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  return Array.isArray(value) ? value.filter(guard) : [];
}

/** 旧版迁移记录形状校验：异常数据回退为 null，不阻断其它数据加载。 */
function normalizeFolderMigration(value: unknown): FolderMigrationRecord | null {
  if (!isRecord(value)) return null;
  const at = value.at;
  const items = value.items;
  if (typeof at !== "string" || !Array.isArray(items)) return null;
  const validItems = items.filter(
    (item): item is FolderMigrationRecord["items"][number] =>
      isRecord(item) &&
      typeof item.key === "string" &&
      typeof item.from === "string" &&
      typeof item.to === "string"
  );
  if (validItems.length !== items.length) return null;
  const before = value.dailyNotesFolderBefore;
  return {
    at,
    items: validItems,
    ...(typeof before === "string" ? { dailyNotesFolderBefore: before } : {}),
  };
}

/** 诊断全局上限。 */
export const DIAGNOSTICS_CAP = 300;
/** 单个分类的最低保留条数：某一类（如 api）刷屏时不能把安全/迁移证据挤掉。 */
export const DIAGNOSTICS_CATEGORY_FLOOR = 50;

/** 超上限时从最旧的一端淘汰，但每个分类至少保留 FLOOR 条；仍超限才硬截断。 */
export function trimDiagnostics(records: DiagnosticRecord[], cap = DIAGNOSTICS_CAP): DiagnosticRecord[] {
  if (records.length <= cap) return records;
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.category, (counts.get(record.category) ?? 0) + 1);
  const kept = [...records];
  for (let i = kept.length - 1; i >= 0 && kept.length > cap; i -= 1) {
    const category = kept[i]?.category;
    if (category && (counts.get(category) ?? 0) > DIAGNOSTICS_CATEGORY_FLOOR) {
      counts.set(category, (counts.get(category) ?? 1) - 1);
      kept.splice(i, 1);
    }
  }
  if (kept.length > cap) kept.length = cap;
  return kept;
}

/** 字段存在但类型/形状异常视为结构损坏；缺失或 null 走默认值补齐，不算损坏。 */
export function corruptFields(loaded: Partial<SedimentData>): string[] {
  const recordKeys = ["days", "reviewedChanges", "editSessions", "settings", "pomodoro"] as const;
  const arrayKeys = ["memos", "workLogs", "toolCalls", "snapshots", "diagnostics", "focusSessions", "pendingWrites", "writeDecisions", "requestReceipts", "agentTasks"] as const;
  const corrupt: string[] = [];
  for (const key of recordKeys) {
    const value = loaded[key];
    if (value != null && !isRecord(value)) corrupt.push(key);
  }
  for (const key of arrayKeys) {
    const value = loaded[key];
    if (value != null && !Array.isArray(value)) corrupt.push(key);
  }
  if (Array.isArray(loaded.agentTasks)) {
    const seen = new Set<string>();
    if (loaded.agentTasks.some(task => {
      if (!validateTaskRecord(task) || seen.has(task.id)) return true;
      seen.add(task.id);
      return false;
    })) corrupt.push("agentTasks");
  }
  return corrupt;
}

/** 缺 request.kind 或 request.args 形状异常的畸形条目会让审批抛裸 TypeError，加载时过滤。 */
function sanitizePendingWrites(value: unknown): PendingWriteRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is PendingWriteRecord =>
          isRecord(item) &&
          typeof item.id === "string" &&
          typeof item.path === "string" &&
          isRecord(item.request) &&
          typeof item.request.kind === "string" &&
          isRecord(item.request.args)
      )
    : [];
}

/** 设置逐字段按默认值类型归一化：单个 null/错误类型不能把备份、目录等配置打穿。 */
export function normalizeSettings(raw: unknown): SedimentSettings {
  const source = isRecord(raw) ? raw : {};
  const next = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof SedimentSettings>) {
    const fallback = DEFAULT_SETTINGS[key];
    const value = source[key];
    if (typeof fallback === "string") {
      if (typeof value === "string") (next[key] as string) = value;
    } else if (typeof fallback === "number") {
      if (typeof value === "number" && Number.isFinite(value)) (next[key] as number) = value;
    } else if (typeof fallback === "boolean") {
      if (typeof value === "boolean") (next[key] as boolean) = value;
    }
  }
  // 工作模式决定权限下限：未知档位一律回落只读，避免手改配置越权写入。
  if (source.profile === undefined && typeof source.lastSeenVersion === "string" && source.lastSeenVersion) {
    next.profile = "custom";
    next.customModules = FEATURES.join(",");
  } else if (!["simple", "enhanced", "custom"].includes(next.profile)) next.profile = "simple";
  if (!(WORK_MODES as readonly string[]).includes(next.agentWorkMode)) {
    next.agentWorkMode = "readonly";
  }
  return next;
}

/** 把已加载的原始数据补齐为完整 SedimentData；不做版本/损坏守卫（由 load 决定）。 */
export function sanitizeLoadedData(loaded: Partial<SedimentData>): SedimentData {
  const memos = onlyValid(loaded.memos, validMemo);
  const stored = Array.isArray(loaded.agentTasks) ? loaded.agentTasks : [];
  const agentTasks: AgentTaskRecord[] = [];
  for (const memo of memos) {
    const matches = stored.filter(item => item && item.id === memo.id);
    if (matches.length === 1 && validateTaskRecord(matches[0])) { agentTasks.push(matches[0]); continue; }
    const migrated = migratedTask(memo);
    if (matches.length || (loaded.agentTasks != null && !Array.isArray(loaded.agentTasks) && migrated)) {
      agentTasks.push({ id: memo.id, revision: 0, state: "uncertain", sourceHash: contentHash(memo.text.trim()), events: [],
        recoveryEvidenceHash: contentHash(JSON.stringify(matches.length ? matches : loaded.agentTasks)),
        recoveryReason: "Corrupt or duplicated task record; verify from recovery/backup before requeue" });
    } else if (migrated) agentTasks.push(migrated);
  }
  return {
    agentTasks,
    version: loaded.version ?? 1,
    days: loaded.days && typeof loaded.days === "object" && !Array.isArray(loaded.days) ? loaded.days : {},
    memos,
    workLogs: onlyValid(loaded.workLogs, validWorkLog),
    toolCalls: onlyValid(loaded.toolCalls, validToolCall),
    agentUsage: {},
    snapshots: onlyValid(loaded.snapshots, validSnapshot),
    reviewedChanges:
      loaded.reviewedChanges && typeof loaded.reviewedChanges === "object" && !Array.isArray(loaded.reviewedChanges)
        ? loaded.reviewedChanges
        : {},
    // 旧版 data.json 没有该字段时默认空数组，保证升级兼容。
    pendingWrites: sanitizePendingWrites(loaded.pendingWrites),
    requestReceipts: onlyValid(loaded.requestReceipts, (item): item is AgentRequestReceipt => isRecord(item) &&
      typeof item.scope === "string" && typeof item.fingerprint === "string" && typeof item.expiresAt === "number" &&
      (item.state === "applying" || item.state === "failed" || (item.state === "completed" && typeof item.status === "number" && typeof item.body === "string"))),
    writeDecisions: onlyValid(loaded.writeDecisions, validWriteDecision),
    diagnostics: trimDiagnostics(onlyValid(loaded.diagnostics, validDiagnostic)),
    editSessions: loaded.editSessions && typeof loaded.editSessions === "object" && !Array.isArray(loaded.editSessions)
      ? loaded.editSessions
      : {},
    folderMigration: normalizeFolderMigration(loaded.folderMigration),
    focusSessions: Array.isArray(loaded.focusSessions) ? loaded.focusSessions : [],
    pomodoro: loaded.pomodoro ?? null,
    settings: normalizeSettings(loaded.settings),
  };
}

/** 聚合字段缺失/异常，或字段为空但流水已有记录时，按现有流水重建。 */
export function normalizeAgentUsage(loaded: unknown, toolCalls: readonly ToolCallRecord[]): AgentUsageMap {
  const usage = sanitizeAgentUsage(loaded);
  return usage && (Object.keys(usage).length > 0 || toolCalls.length === 0)
    ? usage
    : rebuildAgentUsage(toolCalls);
}

/** 逐日补齐字段、截断非法小数并按当前设置重算贡献分。 */
export function normalizeDayRecords(
  days: Record<string, DayRecord>,
  settings: SedimentSettings
): Record<string, DayRecord> {
  const next: Record<string, DayRecord> = {};
  for (const key of Object.keys(days)) {
    const day = { ...createEmptyDay(), ...days[key] };
    day.hourlyWords = Array.from({ length: 24 }, (_, hour) => Number(day.hourlyWords?.[hour]) || 0);
    day.folderWords = day.folderWords ?? {};
    day.wordsAdded = Math.max(0, Math.round(day.wordsAdded));
    day.wordsRemoved = Math.max(0, Math.round(day.wordsRemoved));
    day.edits = Math.max(0, Math.round(day.edits));
    day.notesCreated = Math.max(0, Math.round(day.notesCreated));
    day.tasksCompleted = Math.max(0, Math.round(day.tasksCompleted));
    day.focusMinutes = Math.max(0, Math.round(day.focusMinutes));
    day.activeMinutes = Math.max(0, Math.round(day.activeMinutes));
    day.capturedWords = Math.max(0, Math.round(day.capturedWords));
    day.aiWordsAdded = Math.max(0, Math.round(day.aiWordsAdded));
    day.contribution = computeContribution(day, settings);
    next[key] = day;
  }
  return next;
}
