import { getTaskRecord, taskVisible } from "./task-state";
import { needsReview } from "./review-policy";
/** AgentApi 的只读查询/状态方法：混入到 AgentApi 原型，对外 API 不变。
 *  只依赖公开成员（this.plugin / this.vault / 其他委托方法），故可用 this: AgentApi。 */

import { TFile } from "obsidian";
import { buildWeeklyReview } from "../features/review";
import { buildChangeTimeline } from "../features/change-timeline";
import type { DayRecord, MemoRecord, ToolCallRecord, WorkLogRecord } from "../types";
import { isActiveDay } from "../types";
import { currentActiveStreak } from "../features/streak";
import { addDays, dateKey, lastNDays, parseKey } from "../utils/dates";
import { readBackupThroughVault, restoreBackup } from "../features/audit";
import { normalizeFolder } from "../utils/vault";
import { ApiError, safeAgentPath } from "./api";
import type {
  AgentApi,
  AgentPendingResult,
  DailyContext,
  TodaySnapshot,
  WriteMeta,
} from "./api";

export interface QueryMethods {
  getStats(days?: number): Array<DayRecord & { date: string }>;
  getToday(): TodaySnapshot;
  getActiveContext(): { file: string | null; selection: string; cursorLine: number; cursorParagraph: string };
  semanticSearch(query: string, limit?: number): Promise<Array<{ path: string; score: number; snippet: string }>>;
  logToolCall(tool: string, agent: string, path: string): ToolCallRecord;
  getToolActivity(): { total: number; byTool: Record<string, number>; byAgent: Record<string, number>; recent: Array<{ time: string; tool: string; agent: string; path: string }> };
  getChangeTimeline(limit?: number, agent?: string, path?: string): ReturnType<typeof buildChangeTimeline>;
  getCategories(): { categories: string[]; counts: Record<string, number> };
  getPomodoro(): ReturnType<AgentApi["getPomodoro"]>;
  controlPomodoro(action: string): ReturnType<AgentApi["controlPomodoro"]>;
  getMemos(limit?: number): MemoRecord[];
  getBacklog(): { count: number };
  listWorkLogs(days?: number): WorkLogRecord[];
  getDailyContext(days?: number): DailyContext;
  generateWeeklyReview(date?: string): { date: string; markdown: string };
  getAgentChanges(limit?: number): Array<{ id: string; path: string; time: string; tool: string; agent: string }>;
  revertAgentChange(snapshotId: string, meta?: WriteMeta): Promise<{ path: string; reverted: true } | AgentPendingResult>;
}

export const queryMethods: QueryMethods = {
  getStats(this: AgentApi, days = 30): Array<DayRecord & { date: string }> {
    this.assertOperation("read");
    const count = Math.max(1, Math.min(days, 370));
    return lastNDays(count).map((date) => ({ date, ...this.plugin.store.getDay(date) }));
  },

  getToday(this: AgentApi): TodaySnapshot {
    this.assertOperation("read");
    const store = this.plugin.store;
    const date = dateKey(new Date());
    const day = store.getDay(date);
    // 连续天数与看板/战报共用同一实现（features/streak）：这里不再自己往回减 24 小时，
    // 否则夏令时回拨日会把同一天重复计入。
    const streak = currentActiveStreak((key) => store.getDay(key));
    const todayMemos = store.data.memos.filter((memo) => memo.date === date && this.isReadableMemo(memo));
    return {
      date,
      contribution: day.contribution,
      active: isActiveDay(day),
      streak,
      notesCreated: day.notesCreated,
      wordsAdded: day.wordsAdded,
      tasksCompleted: day.tasksCompleted,
      memos: todayMemos.length,
      backlog: store.data.memos.filter((memo) => !memo.converted && !memo.archived && this.isReadableMemo(memo)).length,
      focusMinutes: day.focusMinutes,
      focusSource: day.focusMinutes > 0 ? "measured" : "none",
    };
  },

  getActiveContext(this: AgentApi) {
    this.assertOperation("read");
    const workspace = this.plugin.app.workspace;
    let file = workspace.getActiveFile();
    if (!file) {
      const leaf = workspace
        .getLeavesOfType("markdown")
        .find((item) => Boolean((item.view as { file?: TFile | null }).file));
      file = (leaf?.view as { file?: TFile | null } | undefined)?.file ?? null;
    }
    const editor = workspace.activeEditor?.editor;
    if (!file || !this.isReadablePath(file.path, file)) {
      return { file: null, selection: "", cursorLine: 0, cursorParagraph: "" };
    }
    const selection = editor?.getSelection() ?? "";
    const cursor = editor?.getCursor() ?? { line: 0, ch: 0 };
    let cursorParagraph = "";
    if (editor) {
      let start = cursor.line;
      let end = cursor.line;
      while (start > 0 && editor.getLine(start - 1).trim() !== "") start -= 1;
      while (end < editor.lineCount() - 1 && editor.getLine(end + 1).trim() !== "") end += 1;
      cursorParagraph = editor.getRange(
        { line: start, ch: 0 },
        { line: end, ch: editor.getLine(end).length }
      );
    }
    return { file: file.path, selection, cursorLine: cursor.line + 1, cursorParagraph };
  },

  async semanticSearch(this: AgentApi, query: string, limit = 10) {
    this.assertOperation("read");
    return this.plugin.semantic.search(String(query ?? ""), limit);
  },

  logToolCall(this: AgentApi, tool: string, agent: string, path: string) {
    return this.plugin.store.logToolCall({ time: new Date().toISOString(), tool, agent, path });
  },

  getToolActivity(this: AgentApi) {
    this.assertOperation("read");
    const byTool: Record<string, number> = {};
    const byAgent: Record<string, number> = {};
    for (const call of this.plugin.store.data.toolCalls) {
      byTool[call.tool] = (byTool[call.tool] ?? 0) + 1;
      byAgent[call.agent || "unknown"] = (byAgent[call.agent || "unknown"] ?? 0) + 1;
    }
    return {
      total: this.plugin.store.data.toolCalls.length,
      byTool,
      byAgent,
      // recent 带路径：越权路径的调用行必须过滤掉，而不是整体 403。
      recent: this.plugin.store.data.toolCalls
        .filter((call) => this.isReadablePath(call.path))
        .slice(0, 20),
    };
  },

  getChangeTimeline(this: AgentApi, limit = 50, agent?: string, path?: string) {
    this.assertOperation("read");
    // 先按放大后的条数取事件，过滤掉越权路径后再截回请求条数，避免过滤后结果被掏空。
    const events = buildChangeTimeline(this.plugin.store.data, {
      limit: limit > 0 ? limit * 4 : limit,
      agent,
      path,
    });
    const readable = events.filter((event) => this.isReadablePath(event.path));
    return limit > 0 ? readable.slice(0, limit) : readable;
  },

  getCategories(this: AgentApi) {
    this.assertOperation("read");
    const counts: Record<string, number> = {};
    const base = normalizeFolder(this.plugin.store.settings.knowledgeFolder);
    for (const file of this.vault.getMarkdownFiles()) {
      if (!base || !file.path.startsWith(`${base}/`) || !this.isReadablePath(file.path)) continue;
      // 分类 = 知识目录下的第一层子目录；knowledgeFolder 可能本身是多级路径，不能取 parts[1]。
      const relative = file.path.slice(base.length + 1);
      const slash = relative.indexOf("/");
      const category = slash > 0 ? relative.slice(0, slash) : "未分类";
      counts[category] = (counts[category] ?? 0) + 1;
    }
    const all = [...new Set([...this.categories(), ...Object.keys(counts)])];
    return { categories: all, counts };
  },

  getPomodoro(this: AgentApi) {
    this.assertOperation("read");
    return this.plugin.pomodoro.state();
  },

  controlPomodoro(this: AgentApi, action: string) {
    const pomodoro = this.plugin.pomodoro;
    if (action === "start") pomodoro.start();
    else if (action === "pause") pomodoro.pause();
    else if (action === "reset") pomodoro.reset();
    else if (action === "skip") pomodoro.skip();
    else pomodoro.toggle();
    return pomodoro.state();
  },

  getMemos(this: AgentApi, limit = 20): MemoRecord[] {
    this.assertOperation("read");
    return this.plugin.store.data.memos
      // 速记可能带来源/产出笔记路径：任一路径越权即整条过滤，不泄露路径与正文。
      .filter(
        (memo) =>
          this.isReadableMemo(memo)
      )
      .slice(0, Math.max(1, Math.min(limit, 200)));
  },

  getBacklog(this: AgentApi) {
    this.assertOperation("read");
    return { count: this.plugin.store.data.memos.filter((memo) => !memo.converted && !memo.archived && this.isReadableMemo(memo)).length };
  },

  listWorkLogs(this: AgentApi, days = 7): WorkLogRecord[] {
    this.assertOperation("read");
    const count = Math.max(1, Math.min(days, 370));
    const since = dateKey(addDays(new Date(), -(count - 1)));
    return this.plugin.store.data.workLogs
      .filter((log) => log.date >= since)
      // 涉及越权文件的工作日志整条过滤：日志正文与文件清单都不得外泄。
      .filter((log) => this.isReadableWorkLog(log));
  },

  getDailyContext(this: AgentApi, days = 7): DailyContext {
    this.assertOperation("read");
    return {
      generatedAt: dateKey(new Date()),
      today: this.getToday(),
      backlog: this.getBacklog().count,
      workLogs: this.listWorkLogs(days),
      memos: this.getMemos(10),
      notes: this.listNotes("", 10),
      agentTasks: this.plugin.store.data.memos.filter(
        (memo) =>
          this.isReadableMemo(memo) && taskVisible(getTaskRecord(this.plugin.store.data.agentTasks, memo), memo) &&
          this.isReadablePath(memo.sourcePath ?? "") &&
          this.isReadablePath(memo.resultPath ?? "")
      ),
      pendingWrites: (this.plugin.store.data.pendingWrites ?? []).filter(record => this.isReadablePath(record.path)).length,
    };
  },

  generateWeeklyReview(this: AgentApi, date?: string) {
    this.assertOperation("read");
    const anchor = date ? parseKey(date) : new Date();
    return { date: dateKey(anchor), markdown: buildWeeklyReview(this.plugin.store, anchor, path => this.isReadablePath(path)) };
  },

  getAgentChanges(this: AgentApi, limit = 20) {
    this.assertOperation("read");
    return this.plugin.store.data.snapshots
      .filter((snapshot) => this.isReadablePath(snapshot.path))
      .slice(0, Math.max(1, Math.min(limit, 100)));
  },

  async revertAgentChange(this: AgentApi, snapshotId: string, meta?: WriteMeta) {
    const snapshot = this.plugin.store.data.snapshots.find((item) => item.id === snapshotId);
    if (!snapshot) throw new ApiError("NOT_FOUND", `快照不存在：${snapshotId}`, 404);
    const safe = safeAgentPath(snapshot.path, this.vault.configDir);
    // assertPathAllowed 内含禁止标签 + 黑白名单 + 操作门禁（A3），撤销同样受约束。
    this.assertPathAllowed(safe, "overwrite");
    const file = this.vault.getAbstractFileByPath(safe);
    if (!(file instanceof TFile)) throw new ApiError("NOT_FOUND", `笔记不存在：${safe}`, 404);
    if (this.hasDeniedTag(file)) {
      throw new ApiError("FORBIDDEN", `撤销被拒绝：${safe} 带有禁止访问的标签`, 403);
    }
    // confirm 档下撤销也是写操作，必须挂起审批；UI 的恢复按钮走另一条已确认路径。
    if (!meta?.replay && needsReview(this.plugin.store.settings, safe, meta, "overwrite")) {
      const before = await this.vault.read(file);
      const backup = await readBackupThroughVault(this.plugin, snapshotId);
      if (!backup.ok) throw new ApiError("NOT_FOUND", "快照文件已被清理，无法撤销", 404);
      return this.holdForConfirm(
        "revert_agent_change", safe, "revert_agent_change", { id: snapshotId },
        before, backup.content, meta
      );
    }
    // 恢复本身会先给当前内容做快照并写一条 restore 决定，避免这次恢复不可逆。
    await restoreBackup(this.plugin, file, snapshotId, {
      pendingId: meta?.replay ? meta.id : undefined,
      checkBase: meta?.checkBase,
      tool: "revert_agent_change",
      agent: meta?.agent || "agent",
    });
    return { path: safe, reverted: true as const };
  },
};
