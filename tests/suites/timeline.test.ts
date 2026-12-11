import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildChangeTimeline,
  findCallByPendingId,
  groupChangeTimeline,
  reviewDecisionOf,
  timelineActionKey,
  timelineCells,
  timelineRangeStart,
} from "../../src/features/change-timeline";
import { buildAuditExport, DEFAULT_EXPORT_OPTIONS } from "../../src/features/export";
import { fakeConfirmPlugin } from "../helpers";
import { AgentApi } from "../../src/agent/api";

test("reviewDecisionOf：兼容旧字符串与带时间戳的新格式", () => {
  assert.equal(reviewDecisionOf("kept"), "kept");
  assert.equal(reviewDecisionOf({ decision: "reverted", time: "2026-01-01T00:00:00.000Z" }), "reverted");
  assert.equal(reviewDecisionOf(undefined), undefined);
});

test("buildChangeTimeline：合并调用/挂起/审批/快照，按时间倒序", () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "old\n" });
  ctx.store.data.toolCalls.push({
    time: "2026-11-22T10:00:00.000Z", tool: "POST /note", agent: "qoder", path: "notes/a.md",
    pendingId: "pw-1", held: true,
  });
  ctx.store.data.pendingWrites.push({
    id: "pw-1", time: "2026-11-22T10:00:01.000Z", tool: "write_note", agent: "qoder",
    path: "notes/a.md", request: { kind: "write_note", args: { path: "notes/a.md", content: "new", mode: "overwrite" } },
    before: "old\n", beforeHash: "deadbeef", after: "new", expectAbsent: false,
  });
  ctx.store.data.snapshots.push({
    id: "snap-1", path: "notes/a.md", time: "2026-11-22T10:02:00.000Z", tool: "write_note", agent: "qoder",
  });
  ctx.store.data.reviewedChanges ??= {};
  ctx.store.data.reviewedChanges["2026-11-22T10:00:00.000Z|notes/a.md"] = {
    decision: "kept", time: "2026-11-22T10:01:30.000Z",
  };

  const events = buildChangeTimeline(ctx.store.data as never);
  assert.deepEqual(events.map((e) => e.kind), ["snapshot", "decision", "pending", "call"]);
  const pending = events.find((e) => e.kind === "pending");
  assert.equal(pending?.hash, "deadbeef");
  const decision = events.find((e) => e.kind === "decision");
  assert.equal(decision?.decision, "kept");
  assert.equal(decision?.snapshotId, "snap-1", "审批事件关联到同一路径的快照");
  assert.ok(findCallByPendingId(ctx.store.data.toolCalls, "pw-1"));
});

test("buildChangeTimeline：驳回的待审写入永久留痕（C1）", () => {
  const ctx = fakeConfirmPlugin();
  ctx.store.data.writeDecisions = [
    {
      id: "decision:pw-2:rejected",
      time: "2026-11-23T09:00:00.000Z",
      pendingId: "pw-2",
      decision: "rejected",
      tool: "write_note",
      agent: "opencode",
      path: "notes/x.md",
      reason: "user_rejected",
    },
  ];
  const events = buildChangeTimeline(ctx.store.data as never);
  const rejected = events.find((e) => e.kind === "decision" && e.status === "rejected");
  assert.ok(rejected, "驳回事件必须出现在时间线");
  assert.equal(rejected?.path, "notes/x.md");
  assert.equal(rejected?.pendingId, "pw-2");
  assert.match(rejected?.title ?? "", /驳回/);
  assert.equal(rejected?.reason, "user_rejected", "Agent 可查到驳回原因（4.1）");
});

test("getChangeTimeline：Agent 可通过 MCP 入口查到驳回结果（4.1）", async () => {
  const ctx = fakeConfirmPlugin();
  ctx.store.data.writeDecisions = [
    {
      id: "decision:pw-9:rejected", time: "2026-11-23T09:00:00.000Z", pendingId: "pw-9",
      decision: "rejected", tool: "patch_note", agent: "opencode", path: "notes/y.md", reason: "stale",
    },
  ];
  const api = new AgentApi(ctx.plugin as never);
  const events = api.getChangeTimeline(50, "opencode");
  const decision = events.find((e) => e.pendingId === "pw-9");
  assert.ok(decision, "MCP 入口返回驳回事件");
  assert.equal(decision?.status, "rejected");
  assert.equal(decision?.reason, "stale");
});

test("buildChangeTimeline：limit/offset/agent/path/includeReads 口径（F15）", () => {
  const ctx = fakeConfirmPlugin();
  ctx.store.data.toolCalls = [
    { time: "2026-11-22T10:00:00.000Z", tool: "GET /stats", agent: "a", path: "x.md" },
    { time: "2026-11-22T11:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md" },
    { time: "2026-11-22T12:00:00.000Z", tool: "POST /note", agent: "b", path: "notes/b.md" },
  ];
  const all = buildChangeTimeline(ctx.store.data as never);
  assert.equal(all.some((e) => e.tool === "GET /stats"), false, "默认排除只读调用");
  const withReads = buildChangeTimeline(ctx.store.data as never, { includeReads: true });
  assert.equal(withReads.some((e) => e.tool === "GET /stats"), true);
  const byAgent = buildChangeTimeline(ctx.store.data as never, { agent: "b" });
  assert.equal(byAgent.length, 1);
  assert.equal(byAgent[0].path, "notes/b.md");
  const byPath = buildChangeTimeline(ctx.store.data as never, { path: "notes/a" });
  assert.equal(byPath.length, 1);
  const paged = buildChangeTimeline(ctx.store.data as never, { limit: 1, offset: 1 });
  assert.equal(paged.length, 1);
  assert.equal(paged[0].path, "notes/a.md", "offset=1 取时间倒序第 2 条");
});

test("groupChangeTimeline：同一 pendingId 的调用/挂起/审批/快照聚成一组", () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "old\n" });
  ctx.store.data.toolCalls.push({
    time: "2026-11-22T10:00:00.000Z", tool: "POST /note", agent: "qoder", path: "notes/a.md",
    pendingId: "pw-1", held: true,
  });
  ctx.store.data.pendingWrites.push({
    id: "pw-1", time: "2026-11-22T10:00:01.000Z", tool: "write_note", agent: "qoder",
    path: "notes/a.md", request: { kind: "write_note", args: { path: "notes/a.md", content: "new", mode: "overwrite" } },
    before: "old\n", beforeHash: "deadbeef", after: "new", expectAbsent: false,
  });
  ctx.store.data.snapshots.push({
    id: "snap-1", path: "notes/a.md", time: "2026-11-22T10:02:00.000Z", tool: "write_note", agent: "qoder",
  });
  ctx.store.data.writeDecisions = [
    {
      id: "decision:pw-1:approved", time: "2026-11-22T10:03:00.000Z", pendingId: "pw-1",
      decision: "approved", tool: "write_note", agent: "qoder", path: "notes/a.md",
      beforeHash: "deadbeef", snapshotId: "snap-1",
    },
  ];

  const groups = groupChangeTimeline(buildChangeTimeline(ctx.store.data as never));
  assert.equal(groups.length, 1, "同一写入链只占一组");
  const group = groups[0];
  assert.equal(group.pendingId, "pw-1");
  assert.deepEqual(group.events.map((event) => event.kind), ["call", "pending", "snapshot", "decision"]);
  assert.deepEqual(group.events.map((event) => event.time), [
    "2026-11-22T10:00:00.000Z",
    "2026-11-22T10:00:01.000Z",
    "2026-11-22T10:02:00.000Z",
    "2026-11-22T10:03:00.000Z",
  ], "链内按时间升序，快照挂回写入链");
  assert.equal(group.status, "approved");
  assert.equal(group.time, "2026-11-22T10:03:00.000Z", "组时间取链内最新事件");
});

test("groupChangeTimeline：无 pendingId 的事件各自成组，组间按时间倒序", () => {
  const ctx = fakeConfirmPlugin();
  ctx.store.data.toolCalls = [
    { time: "2026-11-22T10:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md" },
    { time: "2026-11-22T12:00:00.000Z", tool: "POST /note", agent: "b", path: "notes/b.md" },
  ];
  const groups = groupChangeTimeline(buildChangeTimeline(ctx.store.data as never));
  assert.equal(groups.length, 2);
  assert.equal(groups[0].path, "notes/b.md");
  assert.equal(groups[1].path, "notes/a.md");
  assert.equal(groups[0].events.length, 1);
});

test("timelineRangeStart：本地零点为界，all 不截断", () => {
  const now = new Date(2026, 11, 4, 15, 30);
  assert.equal(timelineRangeStart("all", now), null);
  assert.equal(new Date(timelineRangeStart("today", now) ?? 0).getHours(), 0);
  assert.equal(new Date(timelineRangeStart("today", now) ?? 0).getDate(), 4);
  assert.equal(new Date(timelineRangeStart("7d", now) ?? 0).getDate(), 28, "近 7 天含今天，起点是 11/28");
  assert.equal(new Date(timelineRangeStart("30d", now) ?? 0).getMonth(), 10, "近 30 天跨到 11 月");
});

test("buildAuditExport：JSON 默认哈希路径，CSV 为事件流", () => {  const ctx = fakeConfirmPlugin();
  ctx.store.data.toolCalls.push({
    time: "2026-11-22T10:00:00.000Z", tool: "POST /note", agent: "qoder", path: "Sediment/knowledge/secret.md",
  });
  const json = buildAuditExport(ctx.store as never, DEFAULT_EXPORT_OPTIONS);
  assert.ok(json.includes('"kind": "audit-bundle"'));
  assert.ok(!json.includes("secret.md"), "默认导出不得包含路径原文");
  assert.ok(json.includes("path:"), "路径以短哈希代替");

  const csv = buildAuditExport(ctx.store as never, { ...DEFAULT_EXPORT_OPTIONS, format: "csv" });
  assert.match(csv, /^time,kind,agent,tool,path,title,decision,hash,snapshotId,pendingId,status/);
  assert.ok(csv.includes("qoder"));
});

test("timelineActionKey：动作词按 kind/status 单源判定", () => {
  assert.equal(timelineActionKey({ kind: "call" } as never), "调用");
  assert.equal(timelineActionKey({ kind: "pending", status: "held" } as never), "待审");
  assert.equal(timelineActionKey({ kind: "pending", status: "stale" } as never), "已失效");
  assert.equal(timelineActionKey({ kind: "snapshot" } as never), "快照");
  assert.equal(timelineActionKey({ kind: "decision", decision: "kept" } as never), "保留");
  assert.equal(timelineActionKey({ kind: "decision", decision: "reverted" } as never), "回退");
});

test("timelineCells：行内只留动作 + 文件名，全路径与哈希进悬停", () => {
  const cells = timelineCells({
    kind: "decision",
    agent: "qoder",
    tool: "write_note",
    path: "Sediment/knowledge/灵感/演示.md",
    hash: "deadbeef1234567890",
    snapshotId: "snap-1",
  } as never);
  assert.equal(cells.actionKey, "回退");
  assert.equal(cells.name, "演示.md", "行内只显示文件名");
  assert.ok(cells.title.includes("Sediment/knowledge/灵感/演示.md"), "悬停含全路径");
  assert.ok(cells.title.includes("@qoder"), "悬停含 Agent");
  assert.ok(cells.title.includes("write_note"), "悬停含工具");
  assert.ok(cells.title.includes("sha256:deadbeef1234"), "悬停含哈希前 12 位");
  assert.ok(cells.title.includes("snapshot:snap-1"));

  const noPath = timelineCells({ kind: "call", agent: "a", tool: "GET /stats", path: "" } as never);
  assert.equal(noPath.name, "—");
  assert.equal(noPath.title, "— · @a · GET /stats");
});
