/** 变更时间线：把调用流水、待审写入、审批决定、快照合并成一条可检索的审计事件流。
 *  纯函数，不依赖 Obsidian / DOM；UI 与 MCP 工具共用同一口径。 */
import type { PendingWriteRecord, SedimentData, ReviewChangeValue, ReviewDecision, ToolCallRecord, WriteDecisionRecord } from "../types";
import { parseReviewKey, reviewKeyOf } from "./review-keys";

export type TimelineKind = "call" | "pending" | "decision" | "snapshot";

export interface ChangeTimelineEvent {
  /** 稳定 key，供 UI 列表复用 */
  id: string;
  time: string;
  kind: TimelineKind;
  agent: string;
  tool: string;
  path: string;
  /** 人类可读结论 */
  title: string;
  /** 挂起时冻结的 before 哈希 */
  hash?: string;
  decision?: ReviewDecision;
  snapshotId?: string;
  pendingId?: string;
  status?: "held" | "stale" | "approved" | "rejected";
  /** 审批原因（user_rejected / stale 等），供 Agent 查询驳回结果（4.1） */
  reason?: string;
}

export interface TimelineOptions {
  limit?: number;
  agent?: string;
  path?: string;
  /** 是否包含 GET 等只读调用；默认 false，时间线只展示写入审计链 */
  includeReads?: boolean;
  /** 从第几条开始（用于分页） */
  offset?: number;
}

/** 兼容旧数据：reviewedChanges 的值可能是字符串或带时间戳的对象。 */
export function reviewDecisionOf(value: ReviewChangeValue | undefined): ReviewDecision | undefined {
  if (!value) return undefined;
  return typeof value === "string" ? value : value.decision;
}

function reviewTimeOf(key: string, value: ReviewChangeValue): string {
  if (typeof value !== "string" && value.time) return value.time;
  // 旧格式只有 `time|path` 的 key，用调用时间近似；新键可能带 #n 撞键序号。
  return parseReviewKey(key).time;
}

/** 按 pendingId 找关联调用，供 UI 把「调用→挂起」串起来。 */
export function findCallByPendingId(calls: ToolCallRecord[], pendingId: string): ToolCallRecord | undefined {
  return calls.find((call) => call.pendingId === pendingId);
}

/** 构造时间线，按时间倒序。 */
export function buildChangeTimeline(data: SedimentData, options: TimelineOptions = {}): ChangeTimelineEvent[] {
  const events: ChangeTimelineEvent[] = [];
  const calls = data.toolCalls ?? [];
  const pending = data.pendingWrites ?? [];
  const snapshots = data.snapshots ?? [];
  const reviewed = data.reviewedChanges ?? {};
  const writeDecisions = data.writeDecisions ?? [];

  for (const [index, call] of calls.entries()) {
    if (!options.includeReads && call.tool.startsWith("GET ")) continue;
    events.push({
      // 同毫秒同路径同工具的两次调用会撞 id；附加序号保证每条事件唯一。
      id: `call:${index}:${call.time}|${call.path}|${call.tool}`,
      time: call.time,
      kind: "call",
      agent: call.agent || "agent",
      tool: call.tool,
      path: call.path,
      title: call.tool,
      pendingId: call.pendingId,
      status: call.held ? "held" : undefined,
    });
  }

  for (const item of pending) {
    events.push(pendingEvent(item));
  }

  // 快照按路径预索引并升序排列：审批决定逐条查找「调用之后最早快照」不再全表过滤+排序。
  const snapshotIndex = new Map<string, typeof snapshots>();
  for (const snap of snapshots) {
    const list = snapshotIndex.get(snap.path);
    if (list) list.push(snap);
    else snapshotIndex.set(snap.path, [snap]);
  }
  for (const list of snapshotIndex.values()) {
    list.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  }
  const callByPending = new Map<string, ToolCallRecord>();
  for (const call of calls) {
    if (call.pendingId && !callByPending.has(call.pendingId)) callByPending.set(call.pendingId, call);
  }

  // 采纳/驳回会同时写 reviewedChanges（供列表结案）与 writeDecisions（审计权威）。
  // 时间线只从 writeDecisions 发决定，避免一次采纳显示成两条。
  const decidedKeys = new Set<string>();
  for (const decision of writeDecisions) {
    const call = callByPending.get(decision.pendingId);
    if (call) decidedKeys.add(reviewKeyOf(call));
  }

  for (const [key, value] of Object.entries(reviewed)) {
    if (decidedKeys.has(key)) continue;
    const { time: callTime, path } = parseReviewKey(key);
    const decision = reviewDecisionOf(value);
    if (!decision) continue;
    // 取本次调用之后最早的一份快照，而不是数组里最新的一份。
    const snapshot = (snapshotIndex.get(path) ?? []).find((snap) => snap.time >= callTime);
    events.push({
      id: `decision:${key}`,
      time: reviewTimeOf(key, value),
      kind: "decision",
      agent: snapshot?.agent || "user",
      tool: snapshot?.tool || "review",
      path,
      title: decision === "kept" ? "保留当前版本" : "回退到写入前",
      decision,
      snapshotId: snapshot?.id,
    });
  }

  for (const decision of writeDecisions) {
    events.push(writeDecisionEvent(decision));
  }

  for (const snap of snapshots) {
    events.push({
      id: `snapshot:${snap.id}`,
      time: snap.time,
      kind: "snapshot",
      agent: snap.agent,
      tool: snap.tool,
      path: snap.path,
      title: "写入前快照",
      snapshotId: snap.id,
    });
  }

  let result = events.filter((event) => {
    if (options.agent && event.agent !== options.agent) return false;
    if (options.path && !event.path.includes(options.path)) return false;
    return true;
  });
  result = result.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  const start = Math.max(0, options.offset ?? 0);
  return options.limit && options.limit > 0 ? result.slice(start, start + options.limit) : result;
}

function writeDecisionEvent(decision: WriteDecisionRecord): ChangeTimelineEvent {
  const titles: Record<WriteDecisionRecord["decision"], string> = {
    approved: "已采纳待审写入",
    rejected: "已驳回待审写入",
    stale: "待审写入已失效",
  };
  return {
    id: decision.id,
    time: decision.time,
    kind: "decision",
    agent: decision.agent || "user",
    tool: decision.tool,
    path: decision.path,
    title: titles[decision.decision],
    decision: decision.decision === "rejected" ? "reverted" : decision.decision === "approved" ? "kept" : undefined,
    pendingId: decision.pendingId,
    status: decision.decision,
    hash: decision.beforeHash,
    snapshotId: decision.snapshotId,
    ...(decision.reason ? { reason: decision.reason } : {}),
  };
}

function pendingEvent(item: PendingWriteRecord): ChangeTimelineEvent {
  return {
    id: `pending:${item.id}`,
    time: item.time,
    kind: "pending",
    agent: item.agent,
    tool: item.tool,
    path: item.path,
    title: item.stale ? "待审写入（已失效）" : "待审写入",
    hash: item.beforeHash,
    pendingId: item.id,
    status: item.stale ? "stale" : "held",
  };
}

/** 时间线展示的时间窗；筛选是 UI 口径，MCP 仍按条数分页。 */
export type TimelineRange = "all" | "today" | "7d" | "30d";

/** 时间窗起点（本地零点，毫秒）；all 返回 null 表示不截断。 */
export function timelineRangeStart(range: TimelineRange, now: Date = new Date()): number | null {
  if (range === "all") return null;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === "7d") start.setDate(start.getDate() - 6);
  if (range === "30d") start.setDate(start.getDate() - 29);
  return start.getTime();
}

/** 一条写入链：调用 → 挂起 → 审批决定（+对应快照）聚成一组，避免同一次写入刷三行。 */
export interface TimelineGroup {
  key: string;
  /** 链内最新事件时间，用于排序与日期分组。 */
  time: string;
  /** 链内事件，按时间升序；首行为起点、末行为当前结果。 */
  events: ChangeTimelineEvent[];
  pendingId?: string;
  agent: string;
  tool: string;
  path: string;
  /** 链内最新非快照事件的标题。 */
  title: string;
  status?: ChangeTimelineEvent["status"];
}

/**
 * 按 pendingId 聚合写入链；无 pendingId 的事件（旧 reviewedChanges、独立快照）各自成组。
 * 快照按 snapshotId 挂回曾引用它的写入链，展开时能看到「写入前快照」。
 */
export function groupChangeTimeline(events: ChangeTimelineEvent[]): TimelineGroup[] {
  const groups = new Map<string, TimelineGroup>();
  const snapshotGroup = new Map<string, string>();

  const ensure = (key: string): TimelineGroup => {
    let group = groups.get(key);
    if (!group) {
      group = { key, time: "", events: [], agent: "user", tool: "", path: "", title: "" };
      groups.set(key, group);
    }
    return group;
  };

  for (const event of events) {
    if (!event.pendingId) continue;
    const key = `write:${event.pendingId}`;
    const group = ensure(key);
    group.pendingId = event.pendingId;
    group.events.push(event);
    if (event.snapshotId) snapshotGroup.set(event.snapshotId, key);
  }

  for (const event of events) {
    if (event.pendingId) continue;
    if (event.kind === "snapshot" && event.snapshotId) {
      const key = snapshotGroup.get(event.snapshotId);
      if (key) {
        groups.get(key)?.events.push(event);
        continue;
      }
    }
    ensure(`event:${event.id}`).events.push(event);
  }

  const result = [...groups.values()];
  for (const group of result) {
    group.events.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    const latest = group.events[group.events.length - 1];
    const titleEvent = [...group.events].reverse().find((event) => event.kind !== "snapshot") ?? latest;
    const statusEvent = [...group.events].reverse().find((event) => event.status) ?? latest;
    group.time = latest.time;
    group.title = titleEvent.title;
    group.agent = titleEvent.agent;
    group.tool = titleEvent.tool;
    group.path = titleEvent.path;
    group.status = statusEvent.status;
  }

  return result.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
}

/** 时间线行内的动作词（未翻译源串，渲染层走 t()）：审计口径的单一事实源。 */
export function timelineActionKey(event: ChangeTimelineEvent): string {
  if (event.kind === "decision") return event.decision === "kept" ? "保留" : "回退";
  if (event.kind === "snapshot") return "快照";
  if (event.kind === "pending") return event.status === "stale" ? "已失效" : "待审";
  return "调用";
}

/** 时间线行内三元组：动作词、文件名与悬停全文（全路径 · agent · 工具 · 哈希/快照）。
 *  行内只留「时间 + 动作 + 文件名」，其余细节收到 hover，长路径不再撑爆行宽。 */
export interface TimelineRowCells {
  actionKey: string;
  /** 路径末段；无路径时为 — */
  name: string;
  /** 悬停标题：全路径 · @agent · tool · 哈希/快照 */
  title: string;
}

export function timelineCells(event: ChangeTimelineEvent): TimelineRowCells {
  const name = event.path ? (event.path.split("/").pop() || event.path) : "—";
  const title = [
    event.path || "—",
    `@${event.agent}`,
    event.tool,
    event.hash ? `sha256:${event.hash.slice(0, 12)}` : undefined,
    event.snapshotId ? `snapshot:${event.snapshotId}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return { actionKey: timelineActionKey(event), name, title };
}
