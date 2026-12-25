/** 审计保留上限与自动归档：纯函数（audit-archive）+ 真实 Store 的上限/归档行为。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  archiveFilePath,
  archiveMonthOf,
  clampRetention,
  partitionByMonth,
  toJsonl,
  RETENTION_MAX,
} from "../../src/features/audit-archive";
import { parseRetentionCount } from "../../src/ui/settings-pure";
import { DEFAULT_SETTINGS } from "../../src/types";
import { fakeConfirmPlugin, fakePluginWith, fakeVault, settings } from "../helpers";
import { Store } from "../../src/data/store";

test("clampRetention：非法值回退默认，合法值按硬顶截断", () => {
  assert.equal(clampRetention(300, 500), 300);
  assert.equal(clampRetention(0, 500), 500);
  assert.equal(clampRetention(-5, 500), 500);
  assert.equal(clampRetention("abc", 500), 500);
  assert.equal(clampRetention(undefined, 500), 500);
  assert.equal(clampRetention(1.9, 500), 1);
  assert.equal(clampRetention(999999, 500), RETENTION_MAX);
});

test("archiveMonthOf / archiveFilePath：按月分文件，脏时间归入 unknown", () => {
  assert.equal(archiveMonthOf("2026-12-09T10:00:00.000Z"), "2026-12");
  assert.equal(archiveMonthOf("not-a-time"), "unknown");
  assert.equal(archiveMonthOf(""), "unknown");
  assert.equal(
    archiveFilePath("Sediment/archives", "tool-calls", "2026-12"),
    "Sediment/archives/tool-calls-2026-12.jsonl"
  );
  assert.equal(archiveFilePath("", "memos", "2026-12"), "memos-2026-12.jsonl");
});

test("partitionByMonth / toJsonl：同月聚合、每行一个 JSON、空数组零写入", () => {
  const records = [
    { id: "a", time: "2026-11-30T23:00:00.000Z" },
    { id: "b", time: "2026-12-01T00:00:00.000Z" },
    { id: "c" },
  ];
  const byMonth = partitionByMonth(records);
  assert.deepEqual([...byMonth.keys()].sort(), ["2026-11", "2026-12", "unknown"]);
  assert.equal(byMonth.get("2026-11")?.length, 1);
  assert.equal(byMonth.get("unknown")?.length, 1);

  const text = toJsonl(records.slice(0, 2));
  const lines = text.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]), { id: "a", time: "2026-11-30T23:00:00.000Z" });
  assert.ok(text.endsWith("\n"));
  assert.equal(toJsonl([]), "");
});

test("parseRetentionCount：仅正整数有效，回退 fallback", () => {
  assert.deepEqual(parseRetentionCount("800", 500), { count: 800, valid: true });
  assert.deepEqual(parseRetentionCount(" 600 ", 500), { count: 600, valid: true });
  assert.deepEqual(parseRetentionCount("abc", 500), { count: 500, valid: false });
  assert.deepEqual(parseRetentionCount("0", 500), { count: 500, valid: false });
  assert.deepEqual(parseRetentionCount("-1", 500), { count: 500, valid: false });
  assert.equal(parseRetentionCount("999999", 500).count, RETENTION_MAX);
});

test("默认值：全量覆盖默认关闭，保留上限与归档默认开启", () => {
  assert.equal(DEFAULT_SETTINGS.agentAllowOverwrite, false);
  assert.equal(DEFAULT_SETTINGS.retentionCalls, 500);
  assert.equal(DEFAULT_SETTINGS.retentionSnapshots, 200);
  assert.equal(DEFAULT_SETTINGS.retentionMemos, 2000);
  assert.equal(DEFAULT_SETTINGS.auditAutoArchive, true);
  assert.equal(DEFAULT_SETTINGS.archiveFolder, "Sediment/archives");
  assert.equal(settings().agentAllowOverwrite, false);
});

test("logToolCall：关闭归档时上限仍跟随设置", async () => {
  const ctx = fakeConfirmPlugin({ auditAutoArchive: false, retentionCalls: 3 });
  for (let i = 1; i <= 5; i += 1) {
    ctx.store.logToolCall({ time: `2026-12-0${i}T10:00:00.000Z`, tool: "POST /note", agent: "a", path: `notes/${i}.md` });
  }
  assert.equal(ctx.store.data.toolCalls.length, 3);
  // 最新 3 条留在流水里；最旧的 2 条被挤出（归档写盘另测）。
  assert.deepEqual(ctx.store.data.toolCalls.map((call) => call.path), ["notes/5.md", "notes/4.md", "notes/3.md"]);
});

test("addSnapshot / addMemo：上限分别跟随 retentionSnapshots / retentionMemos", () => {
  const ctx = fakeConfirmPlugin({ auditAutoArchive: false, retentionSnapshots: 2, retentionMemos: 3 });
  for (let i = 1; i <= 4; i += 1) {
    ctx.store.addSnapshot({ id: `snap-${i}`, path: `notes/${i}.md`, time: `2026-12-0${i}T10:00:00.000Z`, tool: "write_note", agent: "a" });
  }
  assert.equal(ctx.store.data.snapshots.length, 2);
  assert.equal(ctx.store.data.snapshots[0].id, "snap-4");
  for (let i = 1; i <= 5; i += 1) {
    ctx.store.addMemo({ id: `memo-${i}`, date: "2026-12-01", time: "10:00", text: `t${i}`, tags: [], converted: false });
  }
  assert.equal(ctx.store.data.memos.length, 3);
});

test("recordWriteDecision：关闭归档时上限固定 500", async () => {
  const ctx = fakeConfirmPlugin({ auditAutoArchive: false });
  for (let i = 1; i <= 502; i += 1) {
    ctx.store.recordWriteDecision(
      { id: `pw-${i}`, tool: "write_note", agent: "a", path: "notes/a.md" },
      "approved"
    );
  }
  assert.equal(ctx.store.data.writeDecisions.length, 500);
});

test("自动归档：被挤出的调用流水写入归档目录（按月 JSONL，追加不覆盖）", async () => {
  const { vault, written } = fakeVault();
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  store.data.settings.backupEnabled = false;
  store.data.settings.retentionCalls = 2;
  store.data.settings.archiveFolder = "Sediment/archives";
  store.data.settings.auditAutoArchive = true;
  for (let i = 1; i <= 5; i += 1) {
    store.logToolCall({
      time: `2026-12-0${i}T10:00:00.000Z`,
      tool: "POST /note",
      agent: "a",
      path: `notes/${i}.md`,
    });
  }
  assert.equal(store.data.toolCalls.length, 2);
  await store.flush();
  const archive = [...written].reverse().find(([path]) => path === "Sediment/archives/tool-calls-2026-12.jsonl");
  assert.ok(archive, "归档文件必须写入库内 Sediment/archives/");
  const lines = archive[1].trimEnd().split("\n");
  assert.equal(lines.length, 3, "被挤出的 3 条全部归档");
  assert.deepEqual(JSON.parse(lines[0]).path, "notes/1.md", "最旧的先归档");

  // 再次触发同一月文件：走 read+write 追加路径，不覆盖已有内容。
  for (let i = 6; i <= 8; i += 1) {
    store.logToolCall({
      time: `2026-12-${String(i).padStart(2, "0")}T10:00:00.000Z`,
      tool: "POST /note",
      agent: "a",
      path: `notes/${i}.md`,
    });
  }
  await store.flush();
  const total = written
    .filter(([path]) => path === "Sediment/archives/tool-calls-2026-12.jsonl")
    .pop();
  assert.ok(total);
  assert.deepEqual(total[1].trimEnd().split("\n").map(line => JSON.parse(line).path),
    [1, 2, 3, 4, 5, 6].map(i => "notes/" + i + ".md"));
});

test("归档读取失败不覆盖原文件，保存时恢复旧记录并保留最新顺序", async () => {
  const { vault, written } = fakeVault();
  vault.adapter.read = async () => { throw new Error("EACCES"); };
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  Object.assign(store.settings, { retentionCalls: 1, backupEnabled: false, auditAutoArchive: true });
  for (const p of ["old", "middle", "new"]) {
    store.logToolCall({ time: "2026-12-02T00:00:00Z", agent: "test", tool: "read", path: p });
  }
  await store.flush();
  assert.equal(written.length, 0);
  assert.deepEqual(store.data.toolCalls.map(c => c.path), ["new", "middle", "old"]);
  const reload = new Store(plugin);
  await reload.load();
  assert.deepEqual(reload.data.toolCalls.map(c => c.path), ["new", "middle", "old"]);
});

test("自动归档关闭时不写盘，记录仍按上限清理", async () => {
  const { vault, written } = fakeVault();
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  store.data.settings.backupEnabled = false;
  store.data.settings.retentionCalls = 2;
  store.data.settings.auditAutoArchive = false;
  for (let i = 1; i <= 4; i += 1) {
    store.logToolCall({ time: `2026-12-0${i}T10:00:00.000Z`, tool: "POST /note", agent: "a", path: `notes/${i}.md` });
  }
  assert.equal(store.data.toolCalls.length, 2);
  await store.flush();
  assert.equal(written.length, 0);
});

test("归档：明确非 ENOENT 错误即使描述含 no such file 仍不覆写", async () => {
  const { vault, written } = fakeVault();
  vault.adapter.read = async () => { throw Object.assign(new Error("no such file during permission check"), { code: "EACCES" }); };
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  Object.assign(store.settings, { retentionCalls: 1, backupEnabled: false, auditAutoArchive: true });
  for (const p of ["old", "new"]) {
    store.logToolCall({ time: "2026-12-02T00:00:00Z", agent: "test", tool: "read", path: p });
  }
  await store.flush();
  assert.equal(written.length, 0);
  assert.deepEqual(store.data.toolCalls.map(c => c.path), ["new", "old"]);
});

test("归档：明确 ENOENT 错误允许创建新归档", async () => {
  const { vault, written } = fakeVault();
  vault.adapter.read = async () => { throw Object.assign(new Error("missing archive"), { code: "ENOENT" }); };
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  Object.assign(store.settings, { retentionCalls: 1, backupEnabled: false, auditAutoArchive: true });
  for (const p of ["old", "new"]) {
    store.logToolCall({ time: "2026-12-02T00:00:00Z", agent: "test", tool: "read", path: p });
  }
  await store.flush();
  assert.equal(written.length, 1);
  assert.equal(JSON.parse(written[0][1]).path, "old");
  assert.deepEqual(store.data.toolCalls.map(c => c.path), ["new"]);
});
