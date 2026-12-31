import { replayDelegatedSource } from "./api-tasks";
import { checkTaskGuard, executeTaskAction } from "./task-ledger";
import type { TaskAction, TaskCommand, TaskArtifact } from "./task-state";
/** confirm 审核队列：挂起 / 采纳 / 驳回 / 文件桥提案 / 重放分发。
 *  以原型混入方式挂在 AgentApi 上，对外 API 不变；逻辑独立成文件便于审查。 */
import { Notice, TFile } from "obsidian";
import { t, tf } from "../i18n";
import { contentHash } from "../utils/hash";
import { findCallByPendingId } from "../features/change-timeline";
import { reviewKeyOf } from "../features/review-keys";
import type { PendingWriteRecord } from "../types";
import { bridgePendingId, type BridgeProposal } from "./bridge-schema";
import { applyPatchToText, type PatchInput } from "./api-patch";
import { ApiError } from "./errors";
import type { AgentApi, AgentPendingResult, KnowledgeInput, WriteMeta } from "./api";

/** 预览与存储上限：before/after 只留前 256KB，避免超大笔记把 data.json 撑爆。 */
const PREVIEW_LIMIT = 256 * 1024;
const TRUNCATION_NOTE = "\n…（预览已截断）";

/** 待审状态视图：Agent 只想知道「我那条写入现在怎样了」，不需要预览正文。 */
export interface PendingStatusItem {
  id: string;
  status: "pending" | "approved" | "rejected" | "stale";
  transactionState?: "pending" | "applying" | "applied" | "failed" | "rejected";
  path: string;
  tool: string;
  agent: string;
  time: string;
  reason?: string;
}

export interface ReviewMethods {
  isConfirmMode(): boolean;
  holdForConfirm(tool: string, path: string, kind: string, args: Record<string, unknown>, before: string, after: string, meta?: WriteMeta): AgentPendingResult;
  listPendingWrites(limit?: number): Array<{ id: string; time: string; tool: string; agent: string; path: string }>;
  getPendingWrite(id: string): PendingWriteRecord | null;
  pendingStatus(id?: string, limit?: number): PendingStatusItem[];
  settlePendingCall(record: PendingWriteRecord, landed: boolean): void;
  assertPendingUnchanged(record: PendingWriteRecord): Promise<void>;
  approvePendingWrite(id: string): Promise<{ path: string }>;
  approvePendingBatch(ids: string[]): Promise<{ approved: string[]; failed: Array<{ id: string; error: string }> }>;
  rejectPendingWrite(id: string, notify?: boolean): { ok: true; path: string };
  importBridgeProposal(proposal: BridgeProposal): Promise<{ pendingId: string; path: string }>;
  replayPending(request: PendingWriteRecord["request"], agent?: string, after?: string, checkBase?: WriteMeta["checkBase"], pendingId?: string): Promise<void>;
}

export const reviewMethods: ReviewMethods = {
  isConfirmMode(this: AgentApi): boolean {
    return this.plugin.store.settings.agentWorkMode === "confirm";
  },

  /** 把一次写入挂起为待审条目并返回给调用方；不落盘、不建目录、不写快照。 */
  holdForConfirm(
    this: AgentApi,
    tool: string,
    path: string,
    kind: string,
    args: Record<string, unknown>,
    before: string,
    after: string,
    meta: WriteMeta = {}
  ): AgentPendingResult {
    const id = meta.id ?? `pw-${Date.now().toString(36)}-${Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    // 请求侧字段直接落 data.json：限制长度，避免超大 path/agent 或预览长期驻留拖慢保存。
    if (path.length > 1024) throw new ApiError("INVALID_INPUT", t("路径过长，最多 1024 字符"), 400);
    const agentName = (meta.agent || "agent").slice(0, 200);
    const toolName = tool.slice(0, 200);
    // 目标是否存在以库内实际状态为准：before 为空既可能是「新建」也可能是「已存在的空文件」，
    // 条目式写入（速记/工作日志/待办）的 before 过去一直传空串，不能再靠它推断。
    const target = this.vault.getAbstractFileByPath(path);
    const expectAbsent = meta.expectAbsent ?? !(target instanceof TFile);
    const beforeHash = expectAbsent ? undefined : contentHash(before);
    // 预览与存储瘦身：before/after 只留前 256KB；beforeHash 仍按完整原文计算，
    // 重放一律走 record.request（write_note 走 record.after），截断不影响落盘内容。
    const beforeTruncated = before.length > PREVIEW_LIMIT;
    const previewBefore = beforeTruncated ? `${before.slice(0, PREVIEW_LIMIT)}${TRUNCATION_NOTE}` : before;
    // 新建、覆盖复用完整 after。追加需保留增量，用于同源审批后的预览重算。
    const isWriteNote = kind === "write_note";
    const afterTruncated = !isWriteNote && after.length > PREVIEW_LIMIT;
    const previewAfter = afterTruncated ? `${after.slice(0, PREVIEW_LIMIT)}${TRUNCATION_NOTE}` : after;
    const storedArgs: Record<string, unknown> = { ...args };
    if (isWriteNote && args.mode !== "append") delete storedArgs.content;
    // 先把调用标记为挂起，再加待审项：addPendingWrite 会触发界面软刷新，
    // 顺序反了会让尚未 held 的调用短暂出现在「变更审查」。
    if (meta.source !== "bridge") {
      this.plugin.store.markToolCallHeld(meta.call ?? null, id);
    }
    const added = this.plugin.store.addPendingWrite({
      id,
      time: new Date().toISOString(),
      tool: toolName,
      agent: agentName,
      ...(meta.changeSetId ? { changeSetId: meta.changeSetId } : {}),
      ...(meta.rationale ? { rationale: meta.rationale.slice(0, 500) } : {}),
      path,
      request: { kind, args: storedArgs },
      ...(meta.taskGuard ? { taskGuard: meta.taskGuard } : {}),
      transactionState: "pending",
      ...(["write_note", "patch_note", "frontmatter", "knowledge"].includes(kind) ? { expectedAfterHash: contentHash(after) } : {}),
      before: previewBefore,
      ...(beforeHash ? { beforeHash } : {}),
      ...(beforeTruncated ? { beforeTruncated: true } : {}),
      expectAbsent,
      after: previewAfter,
      ...(afterTruncated ? { afterTruncated: true } : {}),
      ...(meta.source === "bridge" && meta.proposalId
        ? { source: "bridge" as const, proposalId: meta.proposalId }
        : {}),
    });
    if (!added) {
      // 队列满时拒绝新挂起，并撤销刚标记的 held，避免留下指向不存在待审项的调用。
      if (meta.source !== "bridge") this.plugin.store.dropPendingToolCall(id);
      throw new ApiError(
        "QUEUE_FULL",
        t("待审写入队列已满（100 条），请先处理现有待审项再重试"),
        409
      );
    }
    const message = tf("confirm 模式下写入已挂起待审：{path}", { path });
    this.plugin.store.logDiagnostic("storage", message, `${id} · ${tool}`);
    // 主动提醒用户有待审写入到达；文件桥批量导入不逐条弹窗，避免刷屏。
    if (meta.source !== "bridge") {
      new Notice(`${t("待审写入")}：${path}`);
    }
    return { pending: true, pendingId: id, path, message };
  },

  /** 待审列表（不含大段预览内容，供 Agent / UI 展示）。 */
  listPendingWrites(this: AgentApi, limit = 50) {
    return (this.plugin.store.data.pendingWrites ?? [])
      .slice(0, Math.max(1, Math.min(limit, 100)))
      .map(({ id, time, tool, agent, path }) => ({ id, time, tool, agent, path }));
  },

  getPendingWrite(this: AgentApi, id: string): PendingWriteRecord | null {
    return (this.plugin.store.data.pendingWrites ?? []).find((item) => item.id === id) ?? null;
  },

  /** 待审状态查询：Agent 挂起一条写入后，必须能查清它现在是待审、已采纳、已驳回还是已失效。
   *  门禁与其它读接口一致：读开关先过；列表过滤越权条目，单条越权直接 403。 */
  pendingStatus(this: AgentApi, id?: string, limit = 50): PendingStatusItem[] {
    this.assertOperation("read");
    const pending = this.plugin.store.data.pendingWrites ?? [];
    const decisions = this.plugin.store.data.writeDecisions ?? [];
    const fromPending = (record: PendingWriteRecord): PendingStatusItem => ({
      id: record.id,
      status: record.stale ? "stale" : "pending",
      transactionState: record.transactionState ?? "pending",
      ...(record.failureReason ? { reason: record.failureReason } : {}),
      path: record.path,
      tool: record.tool,
      agent: record.agent,
      time: record.time,
    });
    const fromDecision = (record: (typeof decisions)[number]): PendingStatusItem => ({
      id: record.pendingId,
      status: record.decision,
      transactionState: record.decision === "approved" ? "applied" : record.decision === "rejected" ? "rejected" : "failed",
      path: record.path,
      tool: record.tool,
      agent: record.agent,
      time: record.time,
      ...(record.reason ? { reason: record.reason } : {}),
    });
    if (id) {
      const record = pending.find((item) => item.id === id);
      const decision = decisions.find((item) => item.pendingId === id);
      const target = record ?? decision;
      if (!target) throw new ApiError("NOT_FOUND", tf("待审写入不存在：{id}", { id }), 404);
      if (!this.isReadablePath(target.path)) {
        const message = tf("访问被拒绝：{path} 不在白名单目录内", { path: target.path });
        this.plugin.store.logDiagnostic("security", message);
        throw new ApiError("FORBIDDEN", message, 403);
      }
      return [record ? fromPending(record) : fromDecision(decision as (typeof decisions)[number])];
    }
    // 决定记录最新在前：同一 pendingId 只取最新一条，避免一条写入出现多个状态。
    const decided = new Map<string, PendingStatusItem>();
    for (const item of decisions) {
      if (pending.some((record) => record.id === item.pendingId) || decided.has(item.pendingId)) continue;
      decided.set(item.pendingId, fromDecision(item));
    }
    return [...pending.map(fromPending), ...decided.values()]
      .filter((item) => this.isReadablePath(item.path))
      .slice(0, Math.max(1, Math.min(limit, 100)));
  },

  /** 结算待审写入对应的调用流水：采纳后自动标记已审查（内容已在预览中审过，
   *  不必在「变更审查」再点一次）；驳回则整条移除。时间线仍保留调用与决定记录。 */
  settlePendingCall(this: AgentApi, record: PendingWriteRecord, landed: boolean): void {
    if (!landed) {
      this.plugin.store.dropPendingToolCall(record.id);
      return;
    }
    const call = findCallByPendingId(this.plugin.store.data.toolCalls ?? [], record.id);
    if (this.plugin.store.releaseToolCall(record.id)) {
      if (call) this.plugin.store.reviewChange?.(reviewKeyOf(call), "kept");
      return;
    }
    const logged = this.plugin.store.logToolCall(
      {
        time: new Date().toISOString(),
        tool: `POST ${record.tool}`,
        agent: record.agent,
        path: record.path,
      },
      false
    );
    this.plugin.store.reviewChange?.(reviewKeyOf(logged), "kept");
  },

  /** 采纳前复验：删除/移动 → STALE_PENDING；内容被改 → CONTENT_CHANGED。 */
  async assertPendingUnchanged(this: AgentApi, record: PendingWriteRecord): Promise<void> {
    const file = this.vault.getAbstractFileByPath(record.path);
    if (record.expectAbsent) {
      if (file instanceof TFile) {
        throw new ApiError(
          "CONTENT_CHANGED",
          tf("待审目标在挂起后被创建，请驳回后让 Agent 重发：{path}", { path: record.path }),
          409
        );
      }
      return;
    }
    if (!record.expectAbsent && record.beforeHash === undefined) {
      if (!(file instanceof TFile) || record.beforeTruncated || await this.vault.read(file) !== record.before) {
        throw new ApiError("CONTENT_CHANGED", "Legacy approval baseline cannot be verified", 409);
      }
      record.beforeHash = contentHash(record.before);
    }
    if (!(file instanceof TFile)) {
      throw new ApiError(
        "STALE_PENDING",
        tf("待审写入已失效（目标被删除或移动）：{path}，请驳回后让 Agent 重发", { path: record.path }),
        409
      );
    }
    if (record.beforeHash) {
      const current = await this.vault.read(file);
      if (contentHash(current) !== record.beforeHash) {
        throw new ApiError(
          "CONTENT_CHANGED",
          tf("待审目标内容在挂起后被修改，请驳回后让 Agent 重发：{path}", { path: record.path }),
          409
        );
      }
    }
  },

  /** 采纳：按挂起时保存的原请求重放落盘函数；同 id 并发采纳原子占位。 */
  async approvePendingWrite(this: AgentApi, id: string): Promise<{ path: string }> {
    if (this.approving.has(id)) {
      throw new ApiError("PENDING_IN_FLIGHT", t("该待审写入正在采纳中，请稍候"), 409);
    }
    const lockedPath = this.getPendingWrite(id)?.path;
    if (lockedPath && this.approvingPaths.has(lockedPath)) {
      throw new ApiError("PENDING_IN_FLIGHT", t("该待审写入正在采纳中，请稍候"), 409);
    }
    if (lockedPath) this.approvingPaths.add(lockedPath);
    this.approving.add(id);
    try {
      const record = this.getPendingWrite(id);
      if (!record) throw new ApiError("NOT_FOUND", tf("待审写入不存在：{id}", { id }), 404);
      if (record.stale) {
        throw new ApiError(
          "STALE_PENDING",
          tf("待审写入已失效（目标被删除或移动）：{path}，请驳回后让 Agent 重发", { path: record.path }),
          409
        );
      }
      if (record.request.kind === "knowledge" && record.afterTruncated && !record.expectedAfterHash) {
        // No trustworthy complete preview survives on this historical entry; require a fresh request.
        throw new ApiError("CONTENT_CHANGED", t("预览已变化，请重新打开"), 409);
      }
      await this.assertPendingUnchanged(record);
      if (record.transactionState === "failed" || record.transactionState === "applying") throw new ApiError("STALE_PENDING", "Interrupted transaction requires review", 409);
      record.transactionState = "applying";
      try { await this.plugin.store.saveCritical(); } catch {
        record.transactionState = "pending";
        throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist approval; write cancelled", 503);
      }
      const appliedHash = record.beforeHash;
      // 采纳落盘会触发 vault modify；先豁免同 path 同源的其他待审项，
      // 否则它们会在 rebase 之前被误标 stale，导致「全部采纳」后留下幽灵失效项。
      const siblings = (this.plugin.store.data.pendingWrites ?? [])
        .filter((p) => p.id !== id && p.path === record.path && p.beforeHash === appliedHash && !p.stale)
        .map((p) => p.id);
      this.plugin.store.exemptFromStale(siblings);
      let replayFailed = false;
      // 重放会为本次落盘建快照；记下已有 id，才能把「本次新建的那条」挂到审批决定上。
      let committedHash: string | undefined;
      const snapshotsBefore = new Set((this.plugin.store.data.snapshots ?? []).map((snapshot) => snapshot.id));
      try {
        const expected = record.beforeHash;
        await this.replayPending(record.request, record.agent, record.after, (current, next) => {
          if (record.taskGuard) checkTaskGuard(this, record.taskGuard);
          if (next !== undefined) {
            const exact = ["write_note", "patch_note", "frontmatter", "knowledge"].includes(record.request.kind)
              || (record.request.kind === "worklog" && record.request.args.logTime);
            if (exact && (record.expectedAfterHash ? contentHash(next) !== record.expectedAfterHash : !record.afterTruncated && next !== record.after)) {
              throw new ApiError("CONTENT_CHANGED", t("预览已变化，请重新打开"), 409);
            }
            committedHash = contentHash(next);
          }
          if (record.expectAbsent ? current !== null : expected && (current === null || contentHash(current) !== expected)) {
            throw new ApiError("CONTENT_CHANGED", tf("待审目标内容在挂起后被修改，请驳回后让 Agent 重发：{path}", { path: record.path }), 409);
          }
        }, record.id);
      } catch (error) {
        replayFailed = true;
        // A failed operation is retryable only while the original target is unchanged.
        try {
          await this.assertPendingUnchanged(record);
          record.transactionState = "pending";
        } catch { record.transactionState = "failed"; record.stale = true; record.failureReason = "Write interrupted; inspect target before resubmitting"; }
        await this.plugin.store.saveCritical();
        throw error;
      } finally {
        // 只有采纳成功才豁免到底（rebase 完成后清）；失败时立即撤销豁免。
        if (replayFailed) this.plugin.store.clearStaleExempt(siblings);
      }
      this.plugin.store.removePendingWrite(id);
      // 同源多条 patch 依次采纳：把其余同源项的基线推进到当前内容，
      // 否则 vault modify 事件会把它们误标 stale（「目标内容被修改」）。
      try {
        if (appliedHash) {
          await this.plugin.store.rebasePendingAfterApprove(record.path, appliedHash, (current, sibling) => {
            if (committedHash && contentHash(current) !== committedHash) {
              sibling.stale = true;
              return null;
            }
            // 整篇写入的 after 是独立内容，不依赖 before，保留原预览即可。
            if (sibling.request.kind === "write_note") {
              if (sibling.request.args.mode !== "append") return sibling.after;
              const payload = sibling.request.args.content;
              if (typeof payload === "string") return `${current.trimEnd()}\n\n${payload}`;
              sibling.stale = true;
              return null;
            }
            if (sibling.request.kind !== "patch_note") return null;
            const input = sibling.request.args.input;
            if (!input || typeof input !== "object" || Array.isArray(input)) return null;
            const preview = applyPatchToText(current, input as PatchInput);
            return preview.ok ? preview.result : null;
          });
        }
      } catch (error) {
        // 落盘已经成功；rebase 只影响其余同源待审项的预览基线。
        // 这里不能中断，否则会漏记 approved 决定、调用记录也停在 held。
        this.plugin.store.logDiagnostic(
          "storage",
          tf("采纳后同步同源待审项失败：{error}", {
            error: error instanceof Error ? error.message : String(error),
          }),
          id
        );
      } finally {
        // rebase 无论成功与否，都必须清理豁免，否则兄弟项永久豁免失效检测。
        this.plugin.store.clearStaleExempt(siblings);
      }
      this.settlePendingCall(record, true);
      // 恢复类写入已由 restoreBackup 记录带 snapshotId 的决定，这里不再重复。
      if (record.request.kind !== "revert_agent_change") {
        // 重放期间为该笔记新建的快照（索引最新在前）；没新建就不挂旧快照。
        const snapshotId = (this.plugin.store.data.snapshots ?? []).find(
          (snapshot) => !snapshotsBefore.has(snapshot.id) && snapshot.path === record.path
        )?.id;
        // record.after 是挂起时的预览（可能被截断）；审计哈希必须取实际落盘内容。
        let afterHash = committedHash;
        const landed = this.vault.getAbstractFileByPath(record.path);
        if (!afterHash && landed instanceof TFile) {
          try {
            afterHash = contentHash(await this.vault.read(landed));
          } catch {
            // 读回失败时不把摘要当作文件哈希。
          }
        }
        // 预览被截断过（before/after 超 256KB）：落盘的是完整内容，审计必须能回看这一事实。
        const previewTruncated = record.beforeTruncated === true || record.afterTruncated === true;
        this.plugin.store.recordWriteDecision?.(
          {
            ...record,
            afterHash,
            snapshotId,
            ...(previewTruncated ? { previewTruncated: true } : {}),
          },
          "approved",
          record.source === "bridge" ? "user_approved" : undefined
        );
      }
      await this.plugin.store.saveCritical();
      if (record.source === "bridge") {
        this.bridgeSink?.notifyDecision(record, "approved", "user_approved");
      }
      const message = tf("待审写入已采纳并落盘：{path}", { path: record.path });
      this.plugin.store.logDiagnostic("storage", message, id);
      return { path: record.path };
    } finally {
      this.approving.delete(id);
      if (lockedPath) this.approvingPaths.delete(lockedPath);
    }
  },

  /** 批量采纳同源待审写入：同 path、同源（beforeHash 相同）的多条 patch 顺序落盘。
   *  逐条走与单条采纳相同的复验/replay/rebase，某条锚点已被改掉则该条失败、其余继续，
   *  避免一次改写拆成多条时「采纳一条、其余全废」。 */
  async approvePendingBatch(
    this: AgentApi,
    ids: string[]
  ): Promise<{ approved: string[]; failed: Array<{ id: string; error: string }> }> {
    // 每条采纳由 approvePendingWrite 独立复验锚点与内容哈希，
    // 单条失败不会中断整批，失败项写入 failed 列表供用户逐条处理。
    const approved: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];
    for (const id of new Set(ids)) {
      try {
        await this.approvePendingWrite(id);
        approved.push(id);
      } catch (error) {
        failed.push({ id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const message = tf("同源待审写入已批量采纳：{n} 条成功", { n: approved.length });
    this.plugin.store.logDiagnostic("storage", message, ids.join(", "));
    return { approved, failed };
  },

  /**
   * 驳回：丢弃挂起请求（不落盘），并记一条 rejected 决定到审计时间线。
   * 决定记录按 writeDecisions 封顶（500 条）滚动保留，不是无限增长。
   */
  rejectPendingWrite(this: AgentApi, id: string, notify = true): { ok: true; path: string } {
    // 采纳正在 replay 落盘时不能驳回：否则记录被移除但采纳仍会写入，
    // 时间线同时出现 rejected 决定与实际落盘内容。
    if (this.approving.has(id)) {
      throw new ApiError("PENDING_IN_FLIGHT", t("该待审写入正在采纳中，请稍候"), 409);
    }
    const removed = this.plugin.store.removePendingWrite(id);
    if (!removed) throw new ApiError("NOT_FOUND", tf("待审写入不存在：{id}", { id }), 404);
    this.settlePendingCall(removed, false);
    const reason = removed.stale ? "stale" : "user_rejected";
    this.plugin.store.recordWriteDecision?.(removed, removed.stale ? "stale" : "rejected", reason);
    if (notify && removed.source === "bridge") {
      this.bridgeSink?.notifyDecision(removed, "rejected", reason);
    }
    const message = tf("待审写入已驳回并丢弃：{path}", { path: removed.path });
    this.plugin.store.logDiagnostic("security", message, `${removed.id} · ${removed.tool}`);
    return { ok: true, path: removed.path };
  },

  /** 文件桥导入：校验 + 门禁 + 预览 + 无条件挂起；绝不直接落盘。 */
  async importBridgeProposal(this: AgentApi, proposal: BridgeProposal): Promise<{ pendingId: string; path: string }> {
    if (!proposal.id) throw new ApiError("INVALID_PROPOSAL", t("文件桥提案缺少 id"), 400);
    const meta: WriteMeta = {
      id: bridgePendingId(proposal.id),
      hold: true,
      agent: proposal.agent,
      changeSetId: proposal.changeSetId,
      rationale: proposal.note,
      source: "bridge",
      proposalId: proposal.id,
    };
    let result: { path: string; pending?: true; pendingId?: string } | undefined;
    switch (proposal.tool) {
      case "write_note":
        result = await this.writeNote(
          proposal.args.path,
          proposal.args.content,
          proposal.args.mode,
          false,
          meta
        );
        break;
      case "patch_note":
        result = await this.patchNote(proposal.args.input, false, meta);
        break;
      case "add_knowledge":
        result = await this.addKnowledge(
          // 防冒充：提案身份优先，忽略 input 里自报的 agent。
          { ...proposal.args.input, agent: proposal.agent },
          false,
          meta
        );
        break;
    }
    if (!result?.pending || !result.pendingId) {
      throw new ApiError("INVALID_PROPOSAL", tf("文件桥提案未挂起：{id}", { id: proposal.id }), 400);
    }
    try { await this.plugin.store.saveCritical(); } catch {
      const pending = this.getPendingWrite(result.pendingId);
      if (pending) { pending.transactionState = "failed"; pending.stale = true; pending.failureReason = "Proposal could not be persisted"; }
      throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist file bridge proposal", 503);
    }
    return { pendingId: result.pendingId, path: result.path };
  },

  /** 采纳时的重放分发：各 kind 与写方法一一对应。
   *  after 是挂起时存下的重放载荷（write_note 的完整新内容），旧记录仍可回落到 args.content。 */
  async replayPending(
    this: AgentApi,
    request: PendingWriteRecord["request"],
    agent = "",
    after?: string,
    checkBase?: WriteMeta["checkBase"],
    pendingId?: string
  ): Promise<void> {
    const meta: WriteMeta = agent ? { agent, replay: true } : { replay: true };
    meta.checkBase = checkBase;
    meta.id = pendingId;
    const args = request.args;
    const str = (value: unknown): string =>
      typeof value === "string"
        ? value
        : typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : "";
    // 挂起时固化的目标路径与日期：跨零点采纳不得按当前时间重新推导日期路径。
    const frozenPath = str(args.path);
    if (frozenPath) meta.path = frozenPath;
    const frozenDate = str(args.date);
    if (frozenDate) meta.date = frozenDate;
    const requireRecord = (value: unknown): Record<string, unknown> => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new ApiError("INVALID_PENDING", t("待审写入参数损坏，请驳回后让 Agent 重发"), 400);
      }
      return value as Record<string, unknown>;
    };
    switch (request.kind) {
      case "write_note":
        meta.frozenAppend = args.mode === "append" && typeof args.content !== "string" && after !== undefined;
        await this.writeNote(
          str(args.path),
          args.mode === "append" && typeof args.content === "string" ? args.content : after ?? str(args.content),
          (str(args.mode) || "create") as "create" | "overwrite" | "append",
          true,
          meta
        );
        return;
      case "patch_note":
        await this.patchNote(requireRecord(args.input) as Parameters<AgentApi["patchNote"]>[0], true, meta);
        return;
      case "frontmatter":
        await this.updateFrontmatter(
          str(args.path),
          requireRecord(args.updates ?? {}),
          args.ifMatch ? str(args.ifMatch) : undefined,
          true,
          meta
        );
        return;
      case "knowledge":
        await this.addKnowledge(requireRecord(args.input) as unknown as KnowledgeInput, true, meta);
        return;
      case "memo": {
        if (args.delegated === true || (pendingId && this.getPendingWrite(pendingId)?.tool === "delegate_task")) {
          await replayDelegatedSource(this, args, meta);
          return;
        }
        const memo = await this.addMemo(
          str(args.text),
          Array.isArray(args.tags) ? args.tags.map(String) : [],
          args.sourcePath ? str(args.sourcePath) : undefined,
          typeof args.sourceLine === "number" ? args.sourceLine : undefined,
          true,
          meta
        );
        if (!memo) throw new ApiError("WRITE_FAILED", t("速记写入日记失败，已保留输入，请重试"), 500);
        return;
      }
      case "worklog":
        meta.logTime = str(args.logTime) || undefined;
        await this.recordWorkLog(requireRecord(args.input), true, meta);
        return;
      case "task_complete":
        await this.completeTask(str(args.path), Number(args.line), true, meta);
        return;
      case "task_snapshot":
        await this.snapshotTasks(true, meta);
        return;
      case "claim_agent_task":
      case "complete_agent_task":
        throw new ApiError("STALE_PENDING", "Legacy task proposal must be resubmitted with its revision and lease", 409);
      case "task_transition": {
        const action = str(args.action);
        if (!["claim", "submit", "checkpoint"].includes(action)) throw new ApiError("INVALID_PENDING", "Invalid task action", 400);
        meta.taskCommand = requireRecord(args.command) as unknown as TaskCommand;
        meta.taskArtifact = args.artifact as TaskArtifact | undefined;
        meta.taskGoalHash = str(args.goalHash);
        meta.taskLockHeld = true;
        await executeTaskAction(this, action as TaskAction, str(args.id), args.resultPath ? str(args.resultPath) : undefined, false, meta);
        return;
      }
      case "revert_agent_change":
        await this.revertAgentChange(str(args.id), meta);
        return;
      default:
        throw new ApiError("INVALID_PENDING", tf("未知的待审写入类型：{kind}", { kind: request.kind }), 400);
    }
  },
};
