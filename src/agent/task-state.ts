/** Local task protocol. Task records, not Markdown tags, are authoritative after migration. */
import { taskMarkdownLines } from "../features/task-markdown";
import { contentHash } from "../utils/hash";
import type { MemoRecord } from "../types";

export const TASK_EVENT_LIMIT = 1000;
export type TaskState = "queued" | "running" | "review" | "completed" | "blocked" | "cancelled" | "uncertain";
export type TaskAction = "claim" | "submit" | "accept" | "append" | "steer" | "block" | "cancel" | "requeue" | "checkpoint";
export interface TaskLease {
  runId: string;
  /** Client supplied high-entropy capability; only its digest is persisted. */
  digest: string;
  owner: string;
  expiresAt: number;
}
export interface TaskCommand {
  revision: number;
  commandId: string;
  runId?: string;
  digest?: string;
  text?: string;
  checkpoint?: string;
}
export interface TaskGuard {
  taskId: string;
  commandId: string;
  revision: number;
  runId: string;
  digest: string;
}
export interface TaskArtifact { path: string; hash: string }
export interface TaskEvent {
  commandId: string;
  action: TaskAction;
  revision: number;
  at: string;
  actor: string;
  pendingId?: string;
  text?: string;
  checkpoint?: string;
  artifact?: TaskArtifact;
  projectionHash?: string;
}
export interface AgentTaskRecord {
  id: string;
  revision: number;
  state: TaskState;
  sourceHash: string;
  lease?: TaskLease;
  artifact?: TaskArtifact;
  legacy?: boolean;
  recoveryEvidenceHash?: string;
  recoveryReason?: string;
  /** A durable intent exists before note projection; never silently replay it. */
  applying?: TaskEvent;
  events: TaskEvent[];
}

export function migratedTask(memo: MemoRecord): AgentTaskRecord | undefined {
  const tag = memo.tags;
  const newerTags = ["agent-task-review", "agent-task-blocked", "agent-task-cancelled", "agent-task-uncertain"];
  if (tag.some(t => newerTags.includes(t))) return { id: memo.id, revision: 0, state: "uncertain", sourceHash: contentHash(memo.text.trim()), events: [], recoveryReason: "Task ledger missing for projected state" };
  if (!tag.some(t => ["to-agent", "agent-in-progress", "agent-done"].includes(t))) return undefined;
  const state = tag.includes("agent-done") || memo.converted ? "completed"
    : tag.includes("agent-in-progress") ? "blocked" : "queued";
  return { id: memo.id, revision: 0, state, sourceHash: contentHash(memo.text.trim()), legacy: state !== "queued", events: [] };
}

export function publicTask(task: AgentTaskRecord, now = Date.now()) {
  const { lease, ...rest } = task;
  return {
    ...rest,
    ...(lease ? { lease: { owner: lease.owner, runId: lease.runId, expiresAt: lease.expiresAt } } : {}),
    ...(task.state === "running" && lease && lease.expiresAt <= now ? { leaseExpired: true } : {}),
  };
}

export function projectTaskTags(memo: MemoRecord, state: TaskState): MemoRecord {
  const tags = memo.tags.filter(tag => !["to-agent", "agent-in-progress", "agent-done", "agent-task-review", "agent-task-blocked", "agent-task-cancelled", "agent-task-uncertain"].includes(tag));
  const labels: Record<TaskState, string> = {
    queued: "to-agent", running: "agent-in-progress", review: "agent-task-review", completed: "agent-done",
    blocked: "agent-task-blocked", cancelled: "agent-task-cancelled", uncertain: "agent-task-uncertain",
  };
  return { ...memo, tags: [...tags, labels[state]], converted: state === "completed" };
}

export function getTaskRecord(records: AgentTaskRecord[] | undefined, memo: MemoRecord): AgentTaskRecord | undefined {
  return records?.find(task => task.id === memo.id) ?? migratedTask(memo);
}

export function taskVisible(task: AgentTaskRecord | undefined, memo: MemoRecord): boolean {
  return !!task && !memo.archived && !["completed", "cancelled"].includes(task.state);
}

/** Source line is only a display hint. A moved unique matching checkbox is still the same
 * task; no operation in this protocol auto-toggles the source checkbox. */
export function sourceLineForHash(text: string, hash: string): number | undefined {
  let found: number | undefined;
  for (const {line, number} of taskMarkdownLines(text)) {
    const match = line.match(/^\s*[-*+]\s+\[[ xX]\]\s+(.*)$/);
    if (!match || contentHash(match[1].trim()) !== hash) continue;
    if (found !== undefined) return undefined;
    found = number;
  }
  return found;
}

export function sourceMatches(text: string, hash: string): boolean {
  return sourceLineForHash(text, hash) !== undefined;
}

export function validateTaskRecord(task: unknown): task is AgentTaskRecord {
  if (!task || typeof task !== "object") return false;
  const t = task as AgentTaskRecord;
  const hex = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  const validArtifact = (a: unknown): a is TaskArtifact => !!a && typeof a === "object" && typeof (a as TaskArtifact).path === "string" && hex((a as TaskArtifact).hash);
  const validEvent = (e: unknown): e is TaskEvent => {
    if (!e || typeof e !== "object") return false;
    const v = e as TaskEvent;
    return typeof v.commandId === "string" && typeof v.actor === "string" && typeof v.at === "string"
      && ["claim", "submit", "accept", "append", "steer", "block", "cancel", "requeue", "checkpoint"].includes(v.action)
      && Number.isSafeInteger(v.revision) && (!v.artifact || validArtifact(v.artifact)) && (!v.projectionHash || hex(v.projectionHash));
  };
  return typeof t.id === "string" && Number.isSafeInteger(t.revision) && t.revision >= 0 && hex(t.sourceHash)
    && ["queued", "running", "review", "completed", "blocked", "cancelled", "uncertain"].includes(t.state)
    && Array.isArray(t.events) && t.events.length <= TASK_EVENT_LIMIT + 1 && t.events.every(validEvent)
    && (t.events.length <= TASK_EVENT_LIMIT || (t.state === "cancelled" && t.events.at(-1)?.action === "cancel")
      || (t.state === "completed" && t.events.at(-1)?.action === "accept"))
    && (!t.applying || validEvent(t.applying))
    && (!t.artifact || validArtifact(t.artifact))
    && (!t.lease || (typeof t.lease.runId === "string" && typeof t.lease.owner === "string" && hex(t.lease.digest) && Number.isFinite(t.lease.expiresAt)))
    && (t.state !== "running" || !!t.lease) && (t.state !== "review" || !!t.artifact);
}
