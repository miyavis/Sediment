/** AgentApi 的任务方法（list/complete/delegate/snapshot/claim/complete_agent）。
 *  混入到 AgentApi 原型，对外 API 不变；confirm 挂起与门禁复用类的公开委托方法。 */

import { TFile } from "obsidian";
import { needsReview } from "./review-policy";
import { t, tf } from "../i18n";
import { dateKey, dailyNotePath, isValidDateKey, parseKey } from "../utils/dates";
import { toggleCheckboxLine } from "../features/tasks";
import type { MemoRecord } from "../types";
import { ApiError, safeAgentPath, safeAgentReferencePath } from "./api";
import type { AgentApi, WithPending, AgentPendingResult, WriteMeta } from "./api";

export interface TaskMethods {
  listTasks(scope?: string): Promise<Array<{ path: string; line: number; text: string; date: string; checked: boolean }>>;
  completeTask(path: string, line: number, bypassConfirm?: boolean, meta?: WriteMeta): Promise<WithPending<{ ok: true }>>;
  delegateTask(path: string, line: number, bypassConfirm?: boolean, meta?: WriteMeta): Promise<WithPending<{ id: string }>>;
  snapshotTasks(bypassConfirm?: boolean, meta?: WriteMeta): Promise<WithPending<{ count: number }>>;
  claimAgentTask(id: string, bypassAccess?: boolean, meta?: WriteMeta): Promise<MemoRecord | AgentPendingResult>;
  completeAgentTask(id: string, resultPath?: string, bypassAccess?: boolean, meta?: WriteMeta): Promise<MemoRecord | AgentPendingResult>;
}

function assertLine(line: number): void {
  if (!Number.isInteger(line) || line < 1) {
    throw new ApiError("INVALID_LINE", t("行号必须为正整数"), 400);
  }
}

export const taskMethods: TaskMethods = {
  async listTasks(this: AgentApi, scope = "all") {
    const results = await this.plugin.tasks.list(scope as "today" | "overdue" | "all" | "agent", { accessible: target => this.isReadablePath(target) });
    const memos = new Map(this.plugin.store.data.memos.map(memo => [memo.id, memo]));
    return results.filter(task => this.isReadablePath(task.path) && this.isReadablePath(task.sourcePath ?? "") && (!task.memoId || (memos.has(task.memoId) && this.isReadableMemo(memos.get(task.memoId)!))));
  },

  async completeTask(this: AgentApi, path: string, line: number, bypassConfirm = false, meta?: WriteMeta) {
    assertLine(line);
    const safe = safeAgentPath(path, this.vault.configDir);
    this.assertPathAllowed(safe, "patch");
    const file = this.vault.getAbstractFileByPath(safe);
    const exists = file instanceof TFile;
    if (!bypassConfirm && needsReview(this.plugin.store.settings, safe, meta)) {
      const before = exists ? await this.vault.read(file) : "";
      const after = before.split("\n").map((item, index) => (index === line - 1 ? toggleCheckboxLine(item) : item)).join("\n");
      return this.holdForConfirm("complete_task", safe, "task_complete", { path: safe, line }, before, after, meta);
    }
    // 勾选同样要可回退：落盘前给已存在的笔记建快照（新建目标没有可回退的原文）。
    this.plugin.tracker.markAgentWrite(safe);
    await this.plugin.tasks.complete(safe, line, undefined, (current, next) => {
      meta?.checkBase?.(current, next);
      this.backupNote(safe, current, meta);
    });
    return { ok: true as const };
  },

  async delegateTask(this: AgentApi, path: string, line: number, bypassConfirm = false, meta?: WriteMeta) {
    assertLine(line);
    const safe = safeAgentPath(path, this.vault.configDir);
    this.assertPathAllowed(safe, "read");
    // 重放用挂起时固化的日期与路径：跨零点采纳必须写回挂起那天的日记。
    const today = meta?.date && isValidDateKey(meta.date) ? meta.date : dateKey(new Date());
    const daily = meta?.path ?? dailyNotePath(this.plugin.store.settings, parseKey(today));
    const dailyAbstract = this.vault.getAbstractFileByPath(daily);
    const dailyExists = dailyAbstract instanceof TFile;
    this.assertPathAllowed(daily, dailyExists ? "patch" : "create");
    if (!bypassConfirm && needsReview(this.plugin.store.settings, daily, meta)) {
      const tasks = await this.plugin.tasks.list("all");
      const task = tasks.find((item) => item.path === safe && item.line === line);
      if (!task) throw new ApiError("NOT_FOUND", tf("找不到待办：{path}:{line}", { path: safe, line }), 404);
      const before = dailyExists ? await this.vault.read(dailyAbstract) : "";
      return this.holdForConfirm(
        "delegate_task", daily, "memo",
        { text: task.text, tags: ["to-agent"], sourcePath: safe, sourceLine: line, path: daily, date: today },
        before,
        tf("记一条速记到 {path}", { path: daily }) + `\n${task.text}\n标签：#to-agent`, meta
      );
    }
    // 委派会往日记追加速记：落盘前给已存在的日记建快照。
    return { id: await this.plugin.tasks.delegate(safe, line, today, { path: daily, beforeWrite: (current, next) => {
      meta?.checkBase?.(current, next);
      if (current !== null) this.backupNote(daily, current, meta);
    } }) };
  },

  async snapshotTasks(this: AgentApi, bypassConfirm = false, meta?: WriteMeta) {
    const settings = this.plugin.store.settings;
    // 重放用挂起时固化的日期与路径：跨零点采纳必须写回挂起那天的日记。
    const today = meta?.date && isValidDateKey(meta.date) ? meta.date : dateKey(new Date());
    const date = parseKey(today);
    const path = meta?.path ?? dailyNotePath(settings, date);
    const abstract = this.vault.getAbstractFileByPath(path);
    const dailyExists = abstract instanceof TFile;
    this.assertPathAllowed(path, dailyExists ? "patch" : "create");
    const accessible = (target: string): boolean => this.isReadablePath(target);
    if (!bypassConfirm && needsReview(settings, path, meta)) {
      const overdue = await this.plugin.tasks.list("overdue", { accessible, date });
      const summary = overdue.length
        ? tf("将 {n} 条遗留待办写入 {path}", { n: overdue.length, path })
        : t("没有需要记录的遗留待办");
      const before = dailyExists ? await this.vault.read(abstract) : "";
      return this.holdForConfirm("snapshot_tasks", path, "task_snapshot", { path, date: today }, before, summary, meta);
    }
    // 遗留待办快照会改写日记：落盘前给已存在的日记建快照。
    return { count: await this.plugin.tasks.snapshot({ accessible, date, path, beforeWrite: (current, next) => {
      meta?.checkBase?.(current, next);
      if (current !== null) this.backupNote(path, current, meta);
    } }) };
  },

  async claimAgentTask(this: AgentApi, id: string, bypassAccess = false, meta?: WriteMeta) {
    const memo = this.plugin.store.data.memos.find((item) => item.id === id);
    if (!memo) throw new ApiError("NOT_FOUND", tf("速记不存在：{id}", { id }), 404);
    if (!memo.tags.includes("to-agent")) throw new ApiError("INVALID_INPUT", tf("速记 {id} 不是待办任务", { id }), 400);
    const target = meta?.path ?? memo.vaultPath ?? dailyNotePath(this.plugin.store.settings, parseKey(memo.date));
    const abstract = this.vault.getAbstractFileByPath(target);
    const exists = abstract instanceof TFile;
    if (!bypassAccess) {
      this.assertPathAllowed(target, "patch");
      if (!this.isReadableMemo(memo)) throw new ApiError("FORBIDDEN", "Memo is outside the allowed scope", 403);
      if (!meta?.replay && needsReview(this.plugin.store.settings, target, meta)) {
        const before = exists ? await this.vault.read(abstract) : "";
        return this.holdForConfirm(
          "claim_agent_task", target, "claim_agent_task", { id, path: target, date: memo.date }, before,
          tf("认领 Agent 任务：{text}", { text: memo.text }), meta
        );
      }
    }
    const next = { ...memo, tags: memo.tags.filter(tag => tag !== "to-agent") };
    if (!next.tags.includes("agent-in-progress")) next.tags.push("agent-in-progress");
    await this.plugin.memos.syncTags(next, target, (current, after) => {
      meta?.checkBase?.(current, after);
      if (current !== null) this.backupNote(target, current, meta);
    });
    Object.assign(memo, next);
    this.plugin.store.scheduleSave();
    return memo;
  },

  async completeAgentTask(this: AgentApi, id: string, resultPath?: string, bypassAccess = false, meta?: WriteMeta) {
    const memo = this.plugin.store.data.memos.find((item) => item.id === id);
    if (!memo) throw new ApiError("NOT_FOUND", tf("速记不存在：{id}", { id }), 404);
    // resultPath 只是结果引用（可为 .json/.png 等），按库内路径口径校验，拒绝越界/系统目录与不可见字符。
    const safeResultPath = resultPath ? safeAgentReferencePath(resultPath, this.vault.configDir) : undefined;
    const target = meta?.path ?? memo.vaultPath ?? dailyNotePath(this.plugin.store.settings, parseKey(memo.date));
    const abstract = this.vault.getAbstractFileByPath(target);
    const exists = abstract instanceof TFile;
    if (!bypassAccess) {
      this.assertPathAllowed(target, "patch");
      if (!this.isReadableMemo(memo)) throw new ApiError("FORBIDDEN", "Memo is outside the allowed scope", 403);
      if (!meta?.replay && needsReview(this.plugin.store.settings, target, meta)) {
        const before = exists ? await this.vault.read(abstract) : "";
        return this.holdForConfirm(
          "complete_agent_task", target, "complete_agent_task", { id, resultPath, path: target, date: memo.date }, before,
          tf("完成 Agent 任务：{text}", { text: memo.text }), meta
        );
      }
    }
    const next = { ...memo, tags: memo.tags.filter(tag => tag !== "to-agent" && tag !== "agent-in-progress" && tag !== "agent-done"), converted: true };
    next.tags.push("agent-done");
    if (safeResultPath) next.resultPath = safeResultPath;
    await this.plugin.memos.syncTags(next, target, (current, after) => {
      meta?.checkBase?.(current, after);
      if (current !== null) this.backupNote(target, current, meta);
    });
    Object.assign(memo, next);
    this.plugin.store.scheduleSave();
    return memo;
  },
};
