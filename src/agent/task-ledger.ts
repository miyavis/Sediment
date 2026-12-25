import { realPath, fileIdentity } from "../utils/node";
import { vaultGetFullPath } from "../utils/vault";
/** Actor-neutral, local single-instance task execution and persistence boundary. */
import { TFile } from "obsidian";
import { ApiError } from "./errors";
import { safeAgentPath, safeAgentReferencePath } from "./api";
import type { AgentApi, AgentPendingResult, WriteMeta } from "./api";
import type { MemoRecord } from "../types";
import { dailyNotePath, parseKey } from "../utils/dates";
import { contentHash } from "../utils/hash";
import { needsReview } from "./review-policy";
import { TASK_EVENT_LIMIT, getTaskRecord, projectTaskTags, publicTask, sourceMatches, type TaskAction, type TaskCommand, type TaskEvent, type TaskGuard, type AgentTaskRecord, type TaskArtifact } from "./task-state";

const LEASE_MS = 30 * 60 * 1000;
const locks = new WeakMap<AgentApi, Set<string>>();
const conflict = (msg: string) => new ApiError("TASK_CONFLICT", msg, 409);
const invalid = (msg: string) => new ApiError("INVALID_INPUT", msg, 400);
const unique = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
const validId = (v: unknown): v is string => typeof v === "string" && /^[\w.-]{1,128}$/.test(v);
const validRevision = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const digest = (v: unknown): string => {
  if (typeof v !== "string" || !/^[a-fA-F0-9]{64}$/.test(v)) throw invalid("leaseToken must be a random 32-byte hex string");
  return contentHash(v.toLowerCase());
};

export function acquireTaskLock(api: AgentApi, id: string): () => void {
  let active = locks.get(api);
  if (!active) { active = new Set(); locks.set(api, active); }
  if (active.has(id)) throw conflict("Task transition in flight");
  active.add(id);
  return () => { active.delete(id); };
}

export async function withTaskLock<T>(api: AgentApi, id: string, work: () => Promise<T>): Promise<T> {
  const release = acquireTaskLock(api, id);
  try { return await work(); } finally { release(); }
}

function find(api: AgentApi, id: string, human = false, write = false): { memo: MemoRecord; record: AgentTaskRecord; path: string } {
  const memo = api.plugin.store.data.memos.find(m => m.id === id && !m.archived);
  if (!memo) throw new ApiError("NOT_FOUND", "Task not found", 404);
  const record = getTaskRecord(api.plugin.store.data.agentTasks, memo);
  if (!record) throw invalid("Memo is not an Agent task");
  const path = memo.vaultPath ?? dailyNotePath(api.plugin.store.settings, parseKey(memo.date));
  if (!human && write) api.assertPathAllowed(path, "patch");
  if (!human) api.assertOperation("read");
  if (!human && (!api.isReadableMemo(memo) || !api.isReadablePath(path))) throw new ApiError("FORBIDDEN", "Task outside allowed scope", 403);
  return { memo, record, path };
}

function replaceRecord(api: AgentApi, record: AgentTaskRecord) {
  const records = api.plugin.store.data.agentTasks ??= [];
  const index = records.findIndex(t => t.id === record.id);
  if (index < 0) records.push(record); else records[index] = record;
}

/** One scoped view for mutation and query. Never return historical denied artifact links. */
function scopedPublicTask(api: AgentApi, record: AgentTaskRecord) {
  const visible = (a?: TaskArtifact) => !a || api.isReadablePath(a.path);
  return publicTask({ ...record,
    artifact: visible(record.artifact) ? record.artifact : undefined,
    applying: !record.applying || visible(record.applying.artifact) ? record.applying : undefined,
    events: record.events.filter(event => visible(event.artifact)),
  });
}

/** Completed receipt is historical data, not permission to disclose a result after scope changes. */
export function assertTaskReceiptReadable(api: AgentApi, id: string, serialized: string): void {
  const { record } = find(api, id);
  api.assertOperation("read");
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  const check = (value: unknown, key = ""): void => {
    if (typeof value === "string" && ["sourcePath", "vaultPath", "resultPath", "path"].includes(key) && !api.isReadablePath(value)) {
      throw new ApiError("FORBIDDEN", "Task receipt is outside current scope", 403);
    }
    if (key === "tags" && Array.isArray(value) && api.hasDeniedRecordTags(value.filter((v): v is string => typeof v === "string"))) throw new ApiError("FORBIDDEN", "Task receipt is outside current scope", 403);
    if (Array.isArray(value)) { for (const v of value) check(v); }
    else if (value && typeof value === "object") { for (const [k, v] of Object.entries(value)) check(v, k); }
  };
  check(parsed);
  if (record.artifact && !api.isReadablePath(record.artifact.path)) throw new ApiError("FORBIDDEN", "Task receipt is outside current scope", 403);
}

function sameTaskNote(api: AgentApi, target: string, result: string): boolean {
  if (safeAgentReferencePath(target, api.vault.configDir).toLowerCase() === result.toLowerCase()) return true;
  const a = api.vault.getAbstractFileByPath(target), b = api.vault.getAbstractFileByPath(result);
  if (a && b && (a === b || a.path.toLowerCase() === b.path.toLowerCase())) return true;
  const ap = vaultGetFullPath(api.vault, target), bp = vaultGetFullPath(api.vault, result);
  if (ap && bp) {
    try {
      if (realPath(ap).toLowerCase() === realPath(bp).toLowerCase()) return true;
      const x = fileIdentity(ap), y = fileIdentity(bp);
      if (x.ino && y.ino && x.dev === y.dev && x.ino === y.ino) return true;
    } catch { /* A missing path will be rejected by artifact validation. */ }
  }
  return false;
}

export function taskStatus(api: AgentApi, id?: string, mine?: { runId: string; leaseToken: string }) {
  api.assertOperation("read");
  const mineDigest = mine ? digest(mine.leaseToken) : undefined;
  const rows = api.plugin.store.data.memos.flatMap(memo => {
    try {
      const { record } = find(api, memo.id);
      if (mine && (record.lease?.runId !== mine.runId || record.lease?.digest !== mineDigest)) return [];
      return [{ ...scopedPublicTask(api, record), title: memo.text, sourcePath: memo.sourcePath, sourceLine: memo.sourceLine }];
    } catch { return []; }
  });
  if (id) {
    const result = rows.find(t => t.id === id);
    if (!result) throw new ApiError("NOT_FOUND", "Task not found", 404);
    return result;
  }
  return rows;
}

/** Parse an untrusted command once. No raw capability goes into audit records or MCP results. */
function command(raw: Record<string, unknown> | undefined, record: AgentTaskRecord, human: boolean): TaskCommand {
  if (human && !raw) return { revision: record.revision, commandId: unique() };
  if (!raw || !validRevision(raw.revision) || !validId(raw.commandId)) throw invalid("revision and commandId are required");
  let token: Pick<TaskCommand, "runId" | "digest"> = {};
  if (!human) {
    if (!validId(raw.runId)) throw invalid("runId is required");
    token = { runId: raw.runId, digest: digest(raw.leaseToken) };
  }
  const text = typeof raw.text === "string" ? raw.text.trim() : undefined;
  const checkpoint = typeof raw.checkpoint === "string" ? raw.checkpoint.trim() : undefined;
  if ((text?.length ?? 0) > 4000 || (checkpoint && !/^[\w.-]{1,128}$/.test(checkpoint))) throw invalid("Task input too long or invalid checkpoint reference");
  return { revision: raw.revision, commandId: raw.commandId, ...token, text, checkpoint };
}

function checkLease(record: AgentTaskRecord, c: Pick<TaskCommand, "revision" | "runId" | "digest">): void {
  if (record.state !== "running" || record.applying || record.revision !== c.revision || !record.lease
      || record.lease.runId !== c.runId || record.lease.digest !== c.digest || record.lease.expiresAt <= Date.now()) {
    throw conflict("Task revision/lease/state is no longer valid");
  }
}

export function parseTaskGuard(raw: unknown): TaskGuard {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("Invalid taskBinding");
  const r = raw as Record<string, unknown>;
  if (!validId(r.taskId) || !validId(r.commandId) || !validId(r.runId) || !validRevision(r.revision)) throw invalid("Invalid taskBinding");
  return { taskId: r.taskId, commandId: r.commandId, runId: r.runId, revision: r.revision, digest: digest(r.leaseToken) };
}

export function checkTaskGuard(api: AgentApi, g: TaskGuard): void {
  const { record, path } = find(api, g.taskId);
  api.assertPathAllowed(path, "patch");
  checkLease(record, g);
}

async function readArtifact(api: AgentApi, path: string, human: boolean): Promise<TaskArtifact> {
  const safe = safeAgentReferencePath(path, api.vault.configDir);
  if (!human && !api.isReadablePath(safe)) throw new ApiError("FORBIDDEN", "Artifact outside allowed scope", 403);
  const file = api.vault.getAbstractFileByPath(safe);
  if (!(file instanceof TFile)) throw invalid("Result file must exist");
  if (file.stat && file.stat.size > 16 * 1024 * 1024) throw invalid("Result exceeds 16 MiB");
  // Vault.readBinary is available for non-Markdown attachments; text fallback for fixture Markdown.
  const vault = api.vault;
  if (typeof vault.readBinary === "function") {
    const bytes = await vault.readBinary(file);
    if (bytes.byteLength > 16 * 1024 * 1024) throw invalid("Result exceeds 16 MiB");
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return { path: safe, hash: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("") };
  }
  if (!safe.toLowerCase().endsWith(".md")) throw invalid("Binary digest unavailable");
  return { path: safe, hash: contentHash(await vault.read(file)) };
}

async function validateSource(api: AgentApi, memo: MemoRecord, record: AgentTaskRecord): Promise<void> {
  if (!memo.sourcePath) return;
  const path = safeAgentPath(memo.sourcePath, api.vault.configDir);
  const file = api.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile) || !sourceMatches(await api.vault.read(file), record.sourceHash)) throw conflict("Task source moved ambiguously or changed; inspect source before continuing");
}

export async function executeTaskAction(api: AgentApi, action: TaskAction, id: string, resultPath: string | undefined, human: boolean, meta?: WriteMeta): Promise<MemoRecord | AgentPendingResult> {
  const work = async () => {
    const { record, memo, path } = find(api, id, human, true);
    const target = meta?.path ?? path;
    if (path !== target) throw conflict("Task note location changed");
    if (meta?.replay && meta.taskGoalHash !== contentHash(memo.text)) throw conflict("Task description changed since proposal");
    const safeResultPath = resultPath ? safeAgentReferencePath(resultPath, api.vault.configDir) : undefined;
    if (!human) api.assertPathAllowed(path, "patch");
    const c = meta?.replay && meta.taskCommand ? meta.taskCommand : command(meta?.taskRaw, record, human);
    const inspecting = human && record.state === "uncertain" && ["requeue", "cancel", "block"].includes(action) && !!c.text;
    if ((record.applying && !inspecting) || record.revision !== c.revision || record.events.some(e => e.commandId === c.commandId)) throw conflict("Task revision or command already consumed; inspect status");
    // Reserve one bounded terminal entry. A full history must never prevent the owner
    // from cancelling, or accepting an already submitted and verified artifact.
    const terminal = human && (action === "cancel" || (action === "accept" && record.state === "review"));
    if (record.events.length >= TASK_EVENT_LIMIT && !(terminal && record.events.length === TASK_EVENT_LIMIT)) {
      throw conflict("Task audit history full; close this task before creating a new one");
    }
    let next: AgentTaskRecord = { ...record, applying: undefined, revision: record.revision + 1, events: [...record.events], legacy: false };
    const actor = human ? "owner" : (meta?.agent || "agent").slice(0, 200);
    let artifact: TaskArtifact | undefined;
    const file = api.vault.getAbstractFileByPath(path);
    if (action === "claim") {
      if (record.state !== "queued") throw conflict("Task is not available to claim");
      await validateSource(api, memo, record);
      next = { ...next, state: "running", lease: { runId: c.runId ?? "manual-" + unique(), digest: c.digest ?? contentHash(unique()), owner: actor, expiresAt: Date.now() + LEASE_MS } };
    } else if (action === "submit") {
      if (human || !safeResultPath) throw invalid("Agent must submit a verified result path");
      if (sameTaskNote(api, path, safeResultPath)) throw conflict("Result must be a separate file from the task note");
      checkLease(record, c);
      await validateSource(api, memo, record);
      artifact = await readArtifact(api, safeResultPath, false);
      if (meta?.replay && meta.taskArtifact?.hash !== artifact.hash) throw conflict("Result changed after review proposal");
      next = { ...next, state: "review", artifact, lease: undefined };
    } else if (action === "checkpoint") {
      if (human || !c.checkpoint) throw invalid("A checkpoint reference is required");
      checkLease(record, c);
      next = { ...next, lease: { ...record.lease!, expiresAt: Date.now() + LEASE_MS } };
    } else {
      if (!human) throw new ApiError("FORBIDDEN", "Owner action required", 403);
      if (["completed", "cancelled"].includes(record.state)) throw conflict("Task is already closed");
      if (action === "accept") {
        if (record.state === "review") {
          if (!record.artifact) throw conflict("Task has no submitted artifact");
          artifact = await readArtifact(api, record.artifact.path, true);
          if (artifact.hash !== record.artifact.hash) throw conflict("Submitted result changed; ask for resubmission");
        } else if (record.state !== "queued" && record.state !== "running") {
          throw conflict("Task is not ready for acceptance");
        }
        next = { ...next, state: "completed", lease: undefined };
      } else if (action === "append" || action === "steer") {
        if (!c.text || record.state === "uncertain") throw invalid("Task input is required; resolve uncertain task first");
        // Input is a new intent; revoke old proposals and lease, so a worker must re-read/reclaim.
        next = { ...next, state: "queued", lease: undefined, artifact: undefined };
      } else if (action === "cancel" || action === "block" || action === "requeue") {
        if (record.state === "uncertain" && action === "requeue" && !c.text) throw invalid("Record inspection finding before requeue");
        next = { ...next, state: action === "cancel" ? "cancelled" : action === "block" ? "blocked" : "queued", lease: undefined, artifact: undefined };
      } else throw invalid("Unknown task action");
    }
    if (!human && ["submit", "checkpoint"].includes(action)) checkLease(record, c);
    if (!human && !meta?.replay && needsReview(api.plugin.store.settings, path, meta)) {
      const before = file instanceof TFile ? await api.vault.read(file) : "";
      const held = api.holdForConfirm(action === "claim" ? "claim_agent_task" : action === "checkpoint" ? "checkpoint_agent_task" : "complete_agent_task", path,
        "task_transition", { id, action, command: c, artifact, goalHash: contentHash(memo.text), resultPath: safeResultPath, path }, before,
        `${action} · ${memo.text} · revision ${c.revision}${artifact ? "\n" + artifact.path + " " + artifact.hash : ""}`, meta);
      try { await api.plugin.store.saveCritical(); }
      catch {
        const proposal = api.getPendingWrite(held.pendingId);
        if (proposal) { proposal.transactionState = "failed"; proposal.stale = true; proposal.failureReason = "Task proposal could not be persisted"; }
        await api.plugin.store.saveCritical().catch(() => {});
        throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist task proposal", 503);
      }
      return held;
    }
    const event: TaskEvent = { commandId: c.commandId, action, revision: next.revision, at: new Date().toISOString(), actor, pendingId: meta?.id, text: inspecting ? `Review of interrupted ${record.applying?.commandId ?? "task"}: ${c.text}` : c.text, checkpoint: c.checkpoint, artifact };
    const applying = { ...record, applying: event };
    // A fresh run cannot mutate the note before its intent is persisted.
    replaceRecord(api, applying);
    await api.plugin.store.saveCritical().catch(() => { applying.state = "uncertain"; throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist task intent", 503); });
    try {
      if (artifact && (await readArtifact(api, artifact.path, human)).hash !== artifact.hash) throw conflict("Result changed before task commit");
      if (!human && ["claim", "submit"].includes(action)) await validateSource(api, memo, record);
      const projected = projectTaskTags(memo, next.state);
      if (artifact) projected.resultPath = artifact.path;
      else if (human && safeResultPath) projected.resultPath = safeResultPath;
      if (next.state === "queued" || next.state === "cancelled" || next.state === "blocked") delete projected.resultPath;
      const beforeWrite: NonNullable<WriteMeta["checkBase"]> = (current, after) => {
        if (!human && action !== "claim" && record.lease!.expiresAt <= Date.now()) throw conflict("Task lease expired before write");
        meta?.checkBase?.(current, after);
        if (after !== undefined) event.projectionHash = contentHash(after);
        if (current !== null) api.backupNote(path, current, meta);
      };
      const synced = await api.plugin.memos.syncTags(projected, path, beforeWrite);
      // Real MemoManager returns false if the note/callout no longer exists. Mock legacy
      // fixtures without this optional result remain usable for pure state tests.
      if (synced === false) throw conflict("Task note/callout could not be located; inspect projection");
      Object.assign(memo, projected);
      if (!projected.resultPath) delete memo.resultPath;
      next.events.push(event);
      replaceRecord(api, next);
      // Pending approvals are bound to the old task revision, even when unrelated file bytes did not change.
      for (const pending of api.plugin.store.data.pendingWrites) {
        if (pending.id === meta?.id) continue;
        if (pending.taskGuard?.taskId === id || (["task_transition", "claim_agent_task", "complete_agent_task"].includes(pending.request.kind) && pending.request.args.id === id)) {
          pending.stale = true;
          pending.failureReason = "Task revision advanced";
        }
      }
      await api.plugin.store.saveCritical();
      api.plugin.refreshViews?.(true);
      return { ...memo, task: human ? publicTask(next) : scopedPublicTask(api, next) } as MemoRecord;
    } catch (error) {
      // Keep evidence rather than retrying a possibly committed projection.
      replaceRecord(api, { ...applying, state: "uncertain" });
      await api.plugin.store.saveCritical().catch(() => {});
      throw error;
    }
  };
  return meta?.taskLockHeld ? work() : withTaskLock(api, id, work);
}

export function recoverAgentTasks(apiData: { agentTasks?: AgentTaskRecord[] }): boolean {
  let changed = false;
  for (const rec of apiData.agentTasks ?? []) {
    if (rec.applying && rec.state !== "uncertain") { rec.state = "uncertain"; changed = true; }
  }
  return changed;
}
