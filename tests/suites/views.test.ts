// views — 从 unit.test.ts 拆出，helpers 来自 ../helpers
import { test } from "node:test";
import assert from "node:assert/strict";
import { Notice, TFile, Modal, type Plugin } from "obsidian";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { contentHash } from "../../src/utils/hash";
import { configureAgent, configSnippet, isAgentConfigured, resolveBridgePath } from "../../src/agent/setup";
import * as setupNs from "../../src/agent/setup";
import { BRIDGE_SOURCE } from "../../src/agent/bridge-source";
import {
  computeContribution,
  createEmptyDay,
  DEFAULT_SETTINGS,
  METRICS,
  type AgentUsageMap,
  type DayRecord,
  type FocusSessionRecord,
  type MemoRecord,
  type PendingWriteRecord,
  type PersistedPomodoro,
  type SedimentSettings,
} from "../../src/types";
import {
  dateKey,
  parseKey,
  addDays,
  startOfWeek,
  endOfWeek,
  lastNDays,
  eachDay,
  formatDailyNoteName,
  dailyNotePath,
  hhmm,
  localHHmm,
  localStamp,
  isSameLocalDay,
} from "../../src/utils/dates";
import { countWords, countCheckedTasks, noteDateKey, Tracker, capturedPortion } from "../../src/tracker";
import { PomodoroManager, type PomodoroStorage } from "../../src/features/pomodoro";
import { MemoManager, parseTodoPrefix, parseTodoItems, isAgentTodoMemo } from "../../src/features/memo";
import { buildWeeklyReview } from "../../src/features/review";
import SedimentPlugin from "../../src/main";
import { normalizeFolder } from "../../src/utils/vault";
import { TaskManager } from "../../src/features/tasks";
import { buildStatsCsv, buildExportJson, DEFAULT_EXPORT_OPTIONS } from "../../src/features/export";
import { todayLine } from "../../src/features/embed";
import { Store } from "../../src/data/store";
import {
  isAgentActive,
  rebuildAgentUsage,
  recentDayCount,
  recentHourCount,
  recordAgentUsage,
  sanitizeAgentUsage,
  summarizeAgentUsage,
  totalAgentCalls,
} from "../../src/data/agent-usage";
import { AgentApi, ApiError, safeAgentPath, stampAgentProvenance } from "../../src/agent/api";
import { FileBridge } from "../../src/features/file-bridge";
import { reconcilePendingWrites, markStaleByPaths } from "../../src/agent/reconcile";
import { SemanticIndex, tokenizeSemanticText } from "../../src/agent/semantic";
import { AgentServer, sanitizeServerError, tokensMatch } from "../../src/agent/server";
import { idempotencyKey, redactAuditPath, redactSecrets } from "../../src/agent/security";
import { computeDiff, DiffModal } from "../../src/ui/diff-modal";
import { barChart, escapeAttr, goalRing, mean, multiLine, referenceLines, ring, sparkline } from "../../src/utils/charts";
import { aggregateStrata, listMonths, recentStrataRange } from "../../src/utils/strata";
import { narrowedChartDays, summarizeContribution } from "../../src/utils/overview-stats";
import { logError } from "../../src/utils/log-error";
import { getLocale, localeFromPersisted, setLocale, t, tf } from "../../src/i18n";
import { findViolations, stripComments } from "../../scripts/lint-i18n.mjs";
import {
  inferCategory,
  isOperationAllowed,
  isPathAllowedByMode,
  isPathDenied,
  isSafePathSegmentName,
  listCategories,
  splitList,
} from "../../src/agent/access";
import {
  filterAgentTasks,
  pendingChangeRows,
  pendingPage,
  pendingReviewChanges,
  recentChangeRows,
  reviewedChangeRows,
  reviewBadgeCount,
} from "../../src/views/dashboard/review-queue";
import {
  allocateReviewKey,
  legacyReviewKey,
  migrateReviewKeys,
  parseReviewKey,
  reviewKeyOf,
} from "../../src/features/review-keys";
import { combinedWriteResult, rejectConfirmMessage, renderChangeRows } from "../../src/views/dashboard/sections/agent";
import { approvePendingWrite as approvePendingWriteUi, renderPendingWrites } from "../../src/views/dashboard/sections/agent-pending";
import { renderChangeTimeline } from "../../src/views/dashboard/sections/agent-timeline";
import { agentEmptyHint } from "../../src/views/dashboard/sections/agent-common";
import { dedupeTasks } from "../../src/views/dashboard-view";
import { isDashboardEmpty, shouldShowOnboarding } from "../../src/views/dashboard/onboarding";
import { SETTINGS_SECTIONS, settingsSection } from "../../src/ui/settings-sections";
import {
  OllamaEmbeddingClient,
  cosineSimilarity,
  hashText,
  normalizeEndpoint,
  type RequestFn,
} from "../../src/agent/embedding";
import { renderYearly } from "../../src/views/dashboard/sections/insights";
import { renderHeatmap } from "../../src/views/dashboard/sections/insights-charts";
import { rebuildHistory } from "../../src/features/rebuild";
import { memoWalkTokens } from "../../src/views/memo-view";
import { scanKnowledgeState, type KnowledgeFile } from "../../src/features/knowledge-state";
import { delegateHealthIssues, HEALTH_LABEL, scanNoteHealth } from "../../src/features/health";
import {
  LEGACY_FOLDER_MIGRATIONS,
  migrateLegacyFolders,
  planFolderMigrations,
} from "../../src/features/folder-migration";
import {
  bridgePendingId,
  bridgeProposalIdFromPath,
  bridgeTextTooLarge,
  buildBridgeDecision,
  isBridgeProposalId,
  parseBridgeProposal,
} from "../../src/agent/bridge-schema";
import { TFileWithPath, day, settings, accessSettings, fakeStore, LayoutFn, layoutFn, fakeSetupPlugin, openCodeTarget, fakeVault, fakePluginWith, fakeAgentPlugin, TFileStub, asApiError, HoldResult, memoryVault, fakeConfirmPlugin, pendingIdOf, newTFile, noticeMessages, fakeClock, trackerHarness, pomodoroHarness, memoryStorage, memoHarness, rawHttp, seedAgentMemo, pendingRecord, fakeHealthPlugin, fakeSemanticPlugin, fakeEmbed, migrationHarness, fakeBridgeHarness, proposalPath, decisionPath, freePort } from "../helpers";
test("tracker：跨午夜勾选日记里的待办，计入日记日期而非今天", async () => {
  const h = trackerHarness(
    { "2026-11-19.md": "- [ ] 写周报\n" },
    fakeClock(new Date(2026, 10, 20, 9, 0, 0).getTime()),
    { dailyNoteFolder: "", dailyNoteFormat: "YYYY-MM-DD" }
  );
  await h.tracker.start();
  h.contents.set("2026-11-19.md", "- [x] 写周报\n");
  h.fire("modify", "2026-11-19.md");
  await h.advance(200);
  assert.equal(h.days["2026-11-19"]?.tasksCompleted, 1, "勾选昨天的日记，任务归 11-19");
  assert.equal(h.days["2026-11-20"]?.tasksCompleted ?? 0, 0, "不把昨天的待办算到今天");
});

test("tracker：Agent 抑制期内人的编辑不被吞，窗口结束按实际 diff 补计", async () => {
  const h = trackerHarness({ "notes/a.md": "hello world" }); // 基线 2 词
  await h.tracker.start();
  const key = dateKey(new Date(h.clock.now()));

  h.tracker.markAgentWrite("notes/a.md");
  h.contents.set("notes/a.md", "hello world agent added three"); // Agent 写到 5 词
  h.fire("modify", "notes/a.md");
  await h.advance(200); // 去抖后处理 Agent 写入事件
  assert.equal(h.days[key]?.wordsAdded ?? 0, 0); // Agent 写不计入 humanWrites

  h.contents.set("notes/a.md", "hello world agent added three human edit"); // 窗口内人 +2 词
  h.fire("modify", "notes/a.md");
  await h.advance(200);
  assert.equal(h.days[key]?.wordsAdded ?? 0, 0); // 抑制期内暂缓计分

  await h.advance(10_000); // 窗口结束，按实际 diff 补计人的编辑
  assert.equal(h.days[key].wordsAdded, 2); // 只补计人的 2 词，而非整段 5 词
  assert.equal(h.days[key].edits, 1);
});

test("P1-5：Agent 写入未收到 modify 事件时，结算不得把 Agent 内容计成人的新增", async () => {
  const h = trackerHarness({ "notes/a.md": "hello world" }); // 基线 2 词
  await h.tracker.start();
  const key = dateKey(new Date(h.clock.now()));

  h.tracker.markAgentWrite("notes/a.md");
  h.contents.set("notes/a.md", "hello world agent added three"); // Agent 写到 5 词，但事件未到达
  await h.advance(10_000); // 窗口结束直接结算
  assert.equal(h.days[key]?.wordsAdded ?? 0, 0, "Agent 的 3 词不得记到人头上");
  assert.equal(h.days[key]?.edits ?? 0, 0);
});

test("tracker：窗口过期后的 modify 走 settle 即返回，不回退基线不重复计分", async () => {
  const clock = fakeClock(new Date(2026, 10, 20, 9, 0, 0).getTime());
  const h = trackerHarness({ "notes/a.md": "hello world" }, clock); // 基线 2 词
  await h.tracker.start();
  const key = dateKey(new Date(clock.now()));

  h.tracker.markAgentWrite("notes/a.md");
  h.contents.set("notes/a.md", "hello world agent added three"); // Agent 写到 5 词
  h.fire("modify", "notes/a.md");
  await h.advance(200); // Agent 事件记为基准快照
  assert.equal(h.days[key]?.wordsAdded ?? 0, 0);

  // 人的编辑去抖回调已触发、onModify 正挂起等待快照读取；
  // 此时时间越过窗口末尾，但 settle 定时器被节流尚未触发。
  h.contents.set("notes/a.md", "hello world agent added three human edit"); // 7 词
  h.fire("modify", "notes/a.md");
  clock.advance(120); // 去抖触发，onModify 读到 7 词快照后挂起
  clock.jump(10_000); // 时间越过 endsAt，settle 定时器仍未触发
  h.contents.set("notes/a.md", "hello world agent added three human edit more"); // 8 词
  h.fire("modify", "notes/a.md");
  await new Promise<void>((resolve) => setImmediate(resolve));
  // 过期分支：settle 按最新 8 词快照补计 8-5=3 词后必须直接返回，
  // 不得再用 settle 前的 7 词旧快照回退基线。
  assert.equal(h.days[key].wordsAdded, 3);
  assert.equal(h.days[key].wordsRemoved, 0);
  assert.equal(h.days[key].edits, 1);

  // 后续编辑以 settle 后的 8 词基线计算，不因基线回退重复计分。
  await h.advance(200);
  assert.equal(h.days[key].wordsAdded, 3);
  assert.equal(h.days[key].wordsRemoved, 0);
});

test("tracker：读取失败不把基线清零，恢复后只计真实新增", async () => {
  const h = trackerHarness({ "notes/a.md": "one two three four five" }); // 基线 5 词
  await h.tracker.start();
  const key = dateKey(new Date(h.clock.now()));

  h.failReads.add("notes/a.md");
  h.contents.set("notes/a.md", "one two three four five six");
  h.fire("modify", "notes/a.md");
  await h.advance(200);
  assert.equal(h.days[key]?.wordsRemoved ?? 0, 0, "读取失败不得按 0 词计入删除");

  h.failReads.delete("notes/a.md");
  h.contents.set("notes/a.md", "one two three four five six seven"); // 7 词
  h.fire("modify", "notes/a.md");
  await h.advance(200);
  assert.equal(h.days[key]?.wordsAdded ?? 0, 2, "基线保留后只计真实新增 2 词");
});

test("tracker：无基线文件只建基线，不把整篇内容误计为新增", async () => {
  const h = trackerHarness({});
  await h.tracker.start();
  const key = dateKey(new Date(h.clock.now()));

  h.contents.set("notes/new.md", "one two three four five"); // 5 词，无基线
  h.fire("modify", "notes/new.md");
  await h.advance(200);
  assert.equal(h.days[key]?.wordsAdded ?? 0, 0); // 只建基线，不计分

  h.contents.set("notes/new.md", "one two three four five six seven"); // +2 词
  h.fire("modify", "notes/new.md");
  await h.advance(200);
  assert.equal(h.days[key].wordsAdded, 2); // 之后的真实新增正常计分
});

test("pomodoro：tick 按时间戳换算 remaining，暂停期间不流逝", () => {
  const h = pomodoroHarness();
  h.manager.start();
  h.setNow(h.getNow() + 100_000); // 真实过去 100s，tick 只执行一次
  h.tick();
  assert.equal(h.manager.state().remaining, 25 * 60 - 100); // 不再每次 tick 只减 1s
  h.manager.pause();
  h.setNow(h.getNow() + 60_000);
  h.tick();
  assert.equal(h.manager.state().remaining, 25 * 60 - 100); // 暂停语义保持
});

test("pomodoro：跨天到期补记归属实际完成日期而非今天", () => {
  const h = pomodoroHarness(null, new Date(2026, 10, 20, 23, 59, 0).getTime());
  h.manager.start(); // 到期时刻 = 2026-11-21 00:24
  h.setNow(new Date(2026, 10, 21, 0, 30, 0).getTime()); // tick 迟到，且已跨天
  h.tick();
  assert.equal(h.days["2026-11-21"]?.focusMinutes, 25);
  assert.equal(h.days["2026-11-20"], undefined);
  assert.equal(h.sessions[0].date, "2026-11-21");
  assert.equal(h.manager.state().completed, 1);
});

test("pomodoro：检测到另一存活实例则禁用，心跳过期则正常接管", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const saved: PersistedPomodoro = {
    mode: "focus",
    remaining: 100,
    running: false,
    completed: 0,
    savedAt: now - 5000,
    instanceId: "other-instance",
    heartbeatAt: now - 5000, // 5s 前有心跳 → 存活
  };
  const h = pomodoroHarness(saved, now);
  assert.equal(h.manager.state().disabled, true);
  h.manager.start();
  assert.equal(h.manager.state().running, false); // 禁用后 start 会先接管，不直接启动
  assert.equal(h.manager.state().disabled, false, "toggle/start 路径可显式接管恢复");
  assert.notEqual(h.store.data.pomodoro?.instanceId, "other-instance", "接管后写入本实例标识");

  const stale = pomodoroHarness({ ...saved, heartbeatAt: now - 120_000 }, now);
  assert.equal(stale.manager.state().disabled, false); // 心跳过期 → 接管
  assert.notEqual(stale.store.data.pomodoro?.instanceId, "other-instance"); // 接管立即写入本实例标识
  assert.equal(stale.store.data.pomodoro?.heartbeatAt, now); // 心跳立即刷新，接管窗口近零
});

test("pomodoro：正常退出标记后快速重启立即接管，不再误判为另一存活实例", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const key = "sediment:pomodoro-released:test-vault";
  const saved: PersistedPomodoro = {
    mode: "focus",
    remaining: 1500,
    running: false,
    completed: 0,
    savedAt: now - 11_000,
    instanceId: "previous-instance",
    heartbeatAt: now - 11_000,
  };
  const storage = memoryStorage({ [key]: "previous-instance" });
  const h = pomodoroHarness(saved, now, storage);
  assert.equal(h.manager.state().disabled, false); // 正常退出不算存活
  assert.notEqual(h.store.data.pomodoro?.instanceId, "previous-instance"); // 新实例接管
  assert.equal(h.store.data.pomodoro?.heartbeatAt, now);
  assert.equal(storage.getItem(key), null); // 标记用后清除
});

test("pomodoro：卸载时只有当前持有者写释放标记，禁用实例不碰对方状态", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const key = "sediment:pomodoro-released:test-vault";

  const ownerStorage = memoryStorage();
  const owner = pomodoroHarness(null, now, ownerStorage);
  owner.manager.start();
  const ownerId = owner.store.data.pomodoro?.instanceId;
  owner.manager.shutdown();
  assert.equal(ownerStorage.getItem(key), ownerId);
  assert.equal(owner.store.data.pomodoro?.heartbeatAt, 0); // 同步失效，异步保存失败也能兜底

  const disabledStorage = memoryStorage();
  const disabled = pomodoroHarness(
    {
      mode: "focus",
      remaining: 1500,
      running: false,
      completed: 0,
      savedAt: now - 5_000,
      instanceId: "other-instance",
      heartbeatAt: now - 5_000,
    },
    now,
    disabledStorage
  );
  disabled.manager.shutdown();
  assert.equal(disabledStorage.getItem(key), null);
  assert.equal(disabled.store.data.pomodoro?.instanceId, "other-instance"); // 不覆盖对方
  assert.equal(disabled.store.data.pomodoro?.heartbeatAt, now - 5_000);
});

test("memo：id 锚点兜底——日记正文被手动改过后编辑仍同步且不留孤儿", async () => {
  const h = memoHarness();
  const memo = await h.manager.add("original line", ["a"]);
  assert.ok(memo);
  const path = `Sediment/daily/${dateKey(new Date())}.md`;
  const before = h.contents.get(path) ?? "";
  assert.ok(before.includes(`%%memo:${memo.id}%%`)); // 写入时带行内 id 锚点

  // 用户手动改了日记正文：旧文本匹配失配，id 锚点兜底
  h.contents.set(path, before.replace("> original line", "> manually edited"));
  const updated = await h.manager.edit(memo.id, "brand new text");
  assert.equal(updated?.text, "brand new text");
  const after = h.contents.get(path) ?? "";
  assert.ok(after.includes("> brand new text"));
  assert.ok(!after.includes("manually edited")); // 不留孤儿正文
  assert.ok(!after.includes("> original line"));
});

test("批量预览：write_note + patch_note 同源组按采纳顺序合并，不再只显示单条差异", () => {
  const write = {
    id: "w", time: "2026-11-30T07:53:00.000Z", tool: "write_note", agent: "qoder", path: "a.md",
    request: { kind: "write_note", args: { path: "a.md", content: "A\nB\n", mode: "overwrite" } },
    before: "A\n", after: "A\nB\n", beforeHash: "h1",
  } as PendingWriteRecord;
  const patch = {
    id: "p", time: "2026-11-30T07:54:00.000Z", tool: "patch_note", agent: "qoder", path: "a.md",
    request: { kind: "patch_note", args: { input: { path: "a.md", find: "B", content: "B2", mode: "replace" } } },
    before: "A\nB\n", after: "A\nB2\n", beforeHash: "h1",
  } as PendingWriteRecord;
  const pending = [patch, write];
  // ids 按时间升序传入，与 approvePendingBatch 的 replay 顺序一致。
  assert.equal(combinedWriteResult(pending, ["w", "p"]), "A\nB2\n");
  assert.equal(combinedWriteResult(pending, ["p"]), "A\nB2\n");
  const unsupported = { ...write, id: "u", request: { kind: "add_knowledge", args: {} } } as PendingWriteRecord;
  assert.equal(combinedWriteResult([unsupported, patch], ["u", "p"]), null);
  const create = { ...write, id: "c", expectAbsent: true, before: "", beforeHash: "" } as PendingWriteRecord;
  assert.equal(combinedWriteResult([create, patch], ["c", "p"]), null, "expectAbsent 项不能进入同源批量");
});

test("i18n：英文表覆盖源码中所有 t()/tf() 中文键", () => {
  const root = process.cwd();
  const srcDir = path.join(root, "src");
  const keys = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") && entry.name !== "i18n.ts") {
        const text = fs.readFileSync(full, "utf8");
        for (const match of text.matchAll(/\btf?\(\s*"((?:[^"\\]|\\.)*)"/g)) {
          const key = match[1].replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"');
          if (/[\u4e00-\u9fff]/.test(key)) keys.add(key);
        }
      }
    }
  };
  walk(srcDir);
  const previous = getLocale();
  setLocale("en");
  const missing: string[] = [];
  for (const key of keys) if (t(key) === key) missing.push(key);
  setLocale(previous);
  assert.deepEqual(missing, [], `EN 表缺少翻译：${missing.join(" | ")}`);
});

test("上手引导：未接入 Agent 且未关闭时显示，关闭后不再显示", () => {
  const empty = { days: {}, memos: [], toolCalls: [] };
  assert.equal(isDashboardEmpty(empty), true);
  assert.equal(shouldShowOnboarding(empty, false), true);
  assert.equal(shouldShowOnboarding(empty, true), false, "关闭后引导必须消失");
  // 已有笔记/速记但从未接入 Agent：仍然给引导，避免老用户看不到接入入口。
  const withDay = { ...empty, days: { "2026-12-04": createEmptyDay() } };
  assert.equal(isDashboardEmpty(withDay), true);
  assert.equal(shouldShowOnboarding(withDay, false), true);
  const withMemo = {
    ...empty,
    memos: [{ id: "m1", date: "2026-12-04", time: "10:00", text: "x", tags: [], converted: false }],
  };
  assert.equal(shouldShowOnboarding(withMemo, false), true);
  // 一旦有过 Agent 调用就视为已接入。
  const withCall = {
    ...empty,
    toolCalls: [{ time: "2026-12-04T10:00:00", tool: "write_note", agent: "a", path: "p.md" }],
  };
  assert.equal(shouldShowOnboarding(withCall, false), false);
});

test("看板去重：同一笔记行 / 同一 Agent 速记只保留一条", () => {
  const base = { path: "daily/2026-12-01.md", line: 10, text: "甲", date: "2026-12-01", checked: false, depth: 0 };
  assert.equal(dedupeTasks([base, { ...base }]).length, 1);
  assert.equal(dedupeTasks([base, { ...base, line: 11 }]).length, 2);
  const agent = { path: "", line: 0, text: "x", date: "2026-12-01", checked: false, depth: 0, memoId: "m1" };
  assert.equal(dedupeTasks([agent, { ...agent }]).length, 1);
});

test("导出：默认脱敏时 folderWords 的目录名也要哈希", () => {
  const store = fakeStore();
  store.data.days["2026-11-19"].folderWords = { "私人/项目A": 120 };
  const redacted = buildExportJson(store, DEFAULT_EXPORT_OPTIONS);
  assert.ok(!redacted.includes("私人/项目A"));
  assert.match(redacted, /path:[0-9a-f]{10}/);
  const included = buildExportJson(store, { ...DEFAULT_EXPORT_OPTIONS, includePaths: true });
  assert.ok(included.includes("私人/项目A"));
});

test("parseTodoItems：父事项 + 数字编号列表拆成父子待办", () => {
  assert.deepEqual(parseTodoItems("功能A: 1. 设计 2. 实现 3. 测试"), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
  assert.deepEqual(parseTodoItems("1. 设计 2. 实现"), { items: ["设计", "实现"] });
  assert.deepEqual(parseTodoItems("买菜"), { items: ["买菜"] });
  // 小数不是编号项
  assert.deepEqual(parseTodoItems("3.5 小时"), { items: ["3.5 小时"] });
  assert.deepEqual(parseTodoItems("1.5 倍速"), { items: ["1.5 倍速"] });
});

test("parseTodoItems：随手写法（项目符号 / 父项独占行 / | 拆件）", () => {
  // 父项独占一行 + 行首项目符号
  assert.deepEqual(parseTodoItems("功能A:\n- 设计\n- 实现\n- 测试"), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
  // 单行用 | 拆件，也支持父项
  assert.deepEqual(parseTodoItems("功能A: 设计 | 实现 | 测试"), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
  assert.deepEqual(parseTodoItems("设计 | 实现"), { items: ["设计", "实现"] });
  // 只有项目符号、没有父项
  assert.deepEqual(parseTodoItems("- 设计\n* 实现\n+ 测试"), { items: ["设计", "实现", "测试"] });
  // 父项独占一行 + 单条子项也成立；父项名里的编号会被清掉
  assert.deepEqual(parseTodoItems("功能A:\n- 设计"), { parent: "功能A", items: ["设计"] });
  assert.deepEqual(parseTodoItems("1. 功能A:\n- 设计\n- 实现"), { parent: "功能A", items: ["设计", "实现"] });
  // 顿号 / 分号 / 逗号仍算正文，不误拆
  assert.deepEqual(parseTodoItems("比较 A、B、C"), { items: ["比较 A、B、C"] });
  assert.deepEqual(parseTodoItems("先做 A; 再做 B"), { items: ["先做 A; 再做 B"] });
  // 新样例（速记框 #todo 按钮插入的那句）端到端可解析
  const parsed = parseTodoPrefix("#todo 明天 15:00 功能A: 设计 | 实现 | 测试");
  assert.deepEqual(parseTodoItems(parsed!.content), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
});

test("parseTodoPrefix：非法日期回退今天并标记，不静默归一化", () => {
  const today = dateKey(new Date());
  const parsed = parseTodoPrefix("#todo 2026-13-45 15:00 开会");
  assert.equal(parsed?.date, today);
  assert.equal(parsed?.invalidDate, true);
  assert.equal(parsed?.content, "开会");
  const valid = parseTodoPrefix("#todo 2027-01-05 9:30 开会");
  assert.equal(valid?.date, "2027-01-05");
  assert.equal(valid?.invalidDate, undefined);
});

test("#todo 样例：日期 / 时间 / 父子编号一次解析", () => {
  const parsed = parseTodoPrefix("#todo 明天 15:00 功能A: 1. 设计 2. 实现 3. 测试");
  assert.ok(parsed);
  assert.equal(parsed!.time, "15:00");
  assert.notEqual(parsed!.date, "");
  assert.deepEqual(parseTodoItems(parsed!.content), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
});

test("parseTodoPrefix：非法时间忽略，晚上 12 点按 00:00", () => {
  const bad = parseTodoPrefix("#todo 明天 25:99 开会");
  assert.equal(bad?.invalidTime, true);
  assert.equal(bad?.time, "");
  assert.equal(bad?.content, "开会");
  assert.equal(parseTodoPrefix("#todo 晚上12点 休息")?.time, "00:00");
  assert.equal(parseTodoPrefix("#todo 下午12点 午饭")?.time, "12:00", "下午12点是正午，不是午夜");
  assert.equal(parseTodoPrefix("#todo 15:30 开会")?.time, "15:30");
});

test("#todo 多行样例：父项独占一行 + 项目符号子项端到端解析", () => {
  const input = "#todo 明天 15:00 功能A:\n- 设计\n- 实现\n- 测试";
  const parsed = parseTodoPrefix(input);
  assert.ok(parsed, "多行输入应识别为待办，而不是普通速记");
  assert.equal(parsed!.time, "15:00");
  assert.deepEqual(parseTodoItems(parsed!.content), {
    parent: "功能A", items: ["设计", "实现", "测试"],
  });
});

test("memo：只匹配独占一行的二级标题，不插到 ### 待办 下面", async () => {
  const h = memoHarness();
  const path = "Sediment/daily/2026-12-03.md";
  h.contents.set(path, "# 2026-12-03\n\n### 待办\n- [ ] 三级标题下的占位\n");
  await h.manager.addTask("新待办", "2026-12-03", "");
  const content = h.contents.get(path) ?? "";
  assert.match(content, /^## 待办$/m);
  const h2 = content.indexOf("## 待办");
  const h3 = content.indexOf("### 待办");
  assert.ok(h2 >= 0 && h3 >= 0);
  assert.ok(content.slice(h2).includes("新待办"), "新待办应属于独立二级标题段落");
  assert.ok(!content.slice(h3, h2).includes("新待办"), "不得插到三级标题下面");
});

test("memo：分组待办写成父项 + 缩进子项，各自带勾选框", async () => {
  const h = memoHarness();
  await h.manager.addTasks({ parent: "功能A", items: ["设计", "实现", "测试"] }, "2026-12-02", "15:00");
  const content = h.contents.get("Sediment/daily/2026-12-02.md") ?? "";
  assert.ok(content.includes("- [ ] 功能A"), "父项带勾选框");
  assert.ok(content.includes("\t- [ ] 15:00 · 设计"), "子项缩进且带勾选框");
  assert.ok(content.includes("\t- [ ] 15:00 · 实现"));
  assert.ok(content.includes("\t- [ ] 15:00 · 测试"));
  assert.equal((content.match(/- \[ \] 功能A/g) ?? []).length, 1, "父项只写一次");
});

test("memo：手动待办写到 ## 待办 段落，时间分隔、无 #task 标签", async () => {
  const h = memoHarness();
  const ok = await h.manager.addTask("填写L4打标补充信息", "2026-12-01", "15:00");
  assert.equal(ok, true);
  const path = "Sediment/daily/2026-12-01.md";
  const content = h.contents.get(path) ?? "";
  assert.ok(content.includes("## 待办"), "有独立待办段落");
  assert.ok(content.includes("- [ ] 15:00 · 填写L4打标补充信息"), "时间用 · 分隔");
  assert.ok(!content.includes("#task"), "日记里的复选框不需要 #task 标签，显示更干净");
  // 再记一条无时间的，应加到同一段落。
  await h.manager.addTask("项目周会", "2026-12-01", "");
  const next = h.contents.get(path) ?? "";
  assert.ok(next.includes("- [ ] 项目周会"));
  assert.equal((next.match(/## 待办/g) ?? []).length, 1, "不重复创建段落");
});

test("memo：删除失配尽力按旧文本清理，彻底失配时明确提示", async () => {
  const h = memoHarness();
  const path = `Sediment/daily/${dateKey(new Date())}.md`;

  // 场景 1：锚点被手动删掉但正文还在 → 旧文本兜底清理成功
  const legacy = await h.manager.add("legacy body");
  assert.ok(legacy);
  h.contents.set(
    path,
    (h.contents.get(path) ?? "").replace(` %%memo:${legacy.id}%%`, "")
  );
  assert.equal(await h.manager.remove(legacy.id), true);
  assert.ok(!(h.contents.get(path) ?? "").includes("legacy body"));

  // 场景 2：锚点与正文都被改掉 → 无法定位，删除记录但明确提示
  const orphan = await h.manager.add("to be removed");
  assert.ok(orphan);
  h.contents.set(
    path,
    (h.contents.get(path) ?? "")
      .replace(`%%memo:${orphan.id}%%`, "")
      .replace("> to be removed", "> rewritten by hand")
  );
  noticeMessages.length = 0;
  assert.equal(await h.manager.remove(orphan.id), true);
  assert.equal(h.memos.length, 0);
  assert.ok(noticeMessages.some((message) => message.includes("未找到日记中对应条目")));
});

test("main：generateReview 文件已含本周区间标题时去重跳过", async () => {
  const store = {
    settings: settings(),
    data: { memos: [] as MemoRecord[] },
    getDay: () => createEmptyDay(),
  };
  const markdown = buildWeeklyReview(store as unknown as Store, new Date());
  const heading = markdown.split("\n", 1)[0];
  const weekStart = startOfWeek(new Date(), store.settings.weekStart);
  const path = `${normalizeFolder(store.settings.reviewFolder)}/复盘 ${dateKey(weekStart)}.md`;
  const file = new newTFile(path);
  let previousContent = `# 旧复盘\n\n${heading}\n\n正文`;
  let modifyCalls = 0;
  let opened: unknown = null;
  const fakePlugin = {
    store,
    app: {
      vault: {
        getAbstractFileByPath: (p: string) => (p === path ? file : null),
        createFolder: async () => {},
        read: async () => previousContent,
        modify: async () => {
          modifyCalls += 1;
        },
        create: async () => {
          throw new Error("不应新建文件");
        },
      },
      workspace: {
        getLeaf: () => ({
          openFile: async (f: unknown) => {
            opened = f;
          },
        }),
      },
    },
  };
  const generateReview = (
    SedimentPlugin.prototype as unknown as { generateReview(this: unknown): Promise<void> }
  ).generateReview;

  noticeMessages.length = 0;
  await generateReview.call(fakePlugin);
  assert.equal(modifyCalls, 0); // 不再无限堆叠
  assert.equal(opened, file); // 直接打开已有复盘
  assert.ok(noticeMessages.includes("本周复盘已存在"));

  // 不含本周标题（上周复盘）时仍正常追加
  previousContent = "# 上周复盘\n\n旧内容";
  await generateReview.call(fakePlugin);
  assert.equal(modifyCalls, 1);
});

test("EN locale：周复盘生成内容零 CJK（zh 下仍为中文）", () => {
  const fakeStore = {
    settings: settings(),
    data: {
      memos: [
        { id: "m1", date: dateKey(new Date()), time: "10:00", text: "english memo", tags: [], converted: false },
      ],
    },
    getDay: () => day({ contribution: 5 }),
  } as never;
  setLocale("en");
  try {
    const md = buildWeeklyReview(fakeStore, new Date());
    assert.equal(/[\u4e00-\u9fff]/.test(md), false, md);
    assert.match(md, /Weekly review|review/i);
  } finally {
    setLocale("zh");
  }
  const zh = buildWeeklyReview(fakeStore, new Date());
  assert.match(zh, /工作复盘/);
});

test("reviewBadgeCount：徽章=草稿+变更+待审写入之和，为 0 或非法输入不显示", () => {
  assert.equal(reviewBadgeCount({ drafts: 2, changes: 3, pendingWrites: 4 }), 9);
  assert.equal(reviewBadgeCount({ drafts: 0, changes: 0, pendingWrites: 0 }), 0);
  assert.equal(reviewBadgeCount({ drafts: 1 }), 1); // 缺字段按 0 计
  assert.equal(reviewBadgeCount(null), 0);
  assert.equal(reviewBadgeCount(undefined), 0);
  assert.equal(reviewBadgeCount({ drafts: -1, changes: 2, pendingWrites: 0 }), 0); // 不渲染负数徽章
});

test("pendingPage：待审队列默认 20 条一页，按 20 递增且总量缩小时收敛", () => {
  assert.deepEqual(pendingPage(0, 20), { visible: 0, remaining: 0, nextShown: 20 });
  assert.deepEqual(pendingPage(20, 20), { visible: 20, remaining: 0, nextShown: 40 });
  assert.deepEqual(pendingPage(45, 20), { visible: 20, remaining: 25, nextShown: 40 });
  assert.deepEqual(pendingPage(45, 40), { visible: 40, remaining: 5, nextShown: 60 });
  assert.deepEqual(pendingPage(45, 60), { visible: 45, remaining: 0, nextShown: 65 });
  assert.deepEqual(pendingPage(25, 999), { visible: 25, remaining: 0, nextShown: 45 });
  assert.equal(pendingPage(Number.NaN, Number.NaN).visible, 0);
  assert.equal(pendingPage(10, 0).visible, 10, "异常 shown 回退到默认页大小，不吞数据");
});

test("rejectConfirmMessage：单条带路径、同源批量带条数，确认文案不留占位符", () => {
  const previous = getLocale();
  setLocale("zh");
  try {
    const single = rejectConfirmMessage(1, "notes/a.md");
    assert.match(single, /notes\/a\.md/);
    assert.match(single, /不会被修改/);
    assert.doesNotMatch(single, /\{path\}|\{n\}/);
    const batch = rejectConfirmMessage(3);
    assert.match(batch, /3 条/);
    assert.doesNotMatch(batch, /\{n\}|\{path\}/);
  } finally {
    setLocale(previous);
  }
});

test("filterAgentTasks：只保留速记委派的 Agent 子集，笔记原生待办不混入", () => {
  const tasks = [
    { path: "daily/2026-11-20.md", line: 3, text: "人类待办", date: "2026-11-20", checked: false },
    { path: "", line: 0, text: "Agent 待办", date: "2026-11-20", checked: false, memoId: "m1" },
    { path: "notes/x.md", line: 1, text: "带来源路径的笔记待办", date: "2026-11-19", checked: false, memoId: "m2" },
  ];
  const agent = filterAgentTasks(tasks);
  assert.deepEqual(agent.map((task) => task.text), ["Agent 待办"]);
  assert.equal(filterAgentTasks([]).length, 0);
});

test("pendingReviewChanges：POST 去重 + 仅 md/json + 排除已审查，徽章与卡片同口径", () => {
  const calls = [
    { time: "2026-11-20T10:00:00.000Z", tool: "POST patch_note", agent: "a", path: "n.md" },
    { time: "2026-11-20T09:00:00.000Z", tool: "POST write_note", agent: "a", path: "n.md" }, // 同路径去重
    { time: "2026-11-20T08:00:00.000Z", tool: "GET read_note", agent: "a", path: "r.md" }, // 读调用不待审
    { time: "2026-11-20T07:00:00.000Z", tool: "POST write_note", agent: "a", path: "img.png" }, // 非 md/json
    { time: "2026-11-20T06:00:00.000Z", tool: "POST write_note", agent: "a", path: "done.json" },
    { time: "2026-11-20T05:00:00.000Z", tool: "POST write_note", agent: "a", path: "" }, // 无路径
    { time: "2026-11-20T11:00:00.000Z", tool: "POST write_note", agent: "a", path: "held.md", held: true }, // 挂起中未落盘
  ];
  const reviewed = { "2026-11-20T06:00:00.000Z|done.json": "kept" as const };
  const pending = pendingReviewChanges(calls, reviewed);
  assert.deepEqual(pending.map((call) => call.path), ["n.md"]);
  assert.equal(reviewBadgeCount({ drafts: 0, changes: pending.length, pendingWrites: 0 }), 1);
});

test("pendingChangeRows：目标缺失仍保留一行并标记 missing，徽章与列表不漂移", () => {
  const calls = [
    { time: "2026-11-21T10:06:52.895Z", tool: "POST note", agent: "a", path: "old/template.md" },
    { time: "2026-11-21T10:06:43.602Z", tool: "POST note", agent: "a", path: "keep.md" },
  ];
  const rows = pendingChangeRows(calls, {}, (path) => path === "keep.md");
  assert.deepEqual(rows.map((row) => row.call.path), ["old/template.md", "keep.md"]);
  assert.deepEqual(rows.map((row) => row.missing), [true, false]);
  assert.equal(rows.length, reviewBadgeCount({ drafts: 0, changes: rows.length, pendingWrites: 0 }));
});

test("recentChangeRows：已审查变更仍可见并保留差异入口，但不计入待审徽章", () => {
  const calls = [
    { time: "2026-11-26T10:00:00.000Z", tool: "POST note", agent: "opencode", path: "done.md" },
    { time: "2026-11-26T09:00:00.000Z", tool: "POST patch_note", agent: "opencode", path: "pending.md" },
    { time: "2026-11-26T08:00:00.000Z", tool: "POST note", agent: "opencode", path: "done.md" }, // 同路径去重
    { time: "2026-11-26T07:00:00.000Z", tool: "GET read_note", agent: "opencode", path: "r.md" },
  ];
  const reviewed = { "2026-11-26T10:00:00.000Z|done.md": "kept" as const };
  const rows = recentChangeRows(calls, reviewed, () => true);
  assert.deepEqual(rows.map((row) => row.call.path), ["done.md", "pending.md"]);
  assert.deepEqual(rows.map((row) => row.reviewed), [true, false]);
  assert.equal(pendingReviewChanges(calls, reviewed).length, 1, "徽章仍只数未审查项");
});

test("reviewedChangeRows：已审查项归入变更历史，与待审行互补不重叠", () => {
  const calls = [
    { time: "2026-11-30T01:00:00.000Z", tool: "POST note", agent: "a", path: "done.md" },
    { time: "2026-11-30T02:00:00.000Z", tool: "POST patch_note", agent: "a", path: "pending.md" },
  ];
  const reviewed = { "2026-11-30T01:00:00.000Z|done.md": "kept" as const };
  const history = reviewedChangeRows(calls, reviewed, () => true);
  const pending = pendingChangeRows(calls, reviewed, () => true);
  assert.deepEqual(history.map((r) => r.call.path), ["done.md"]);
  assert.deepEqual(pending.map((r) => r.call.path), ["pending.md"]);
  assert.equal(history.length + pending.length, recentChangeRows(calls, reviewed, () => true).length);
  assert.ok(history.every((r) => r.reviewed), "历史行都是已审查");
});

test("review-keys：同毫秒同路径的多次调用分配不同审查键，路径段可解析", () => {
  const time = "2026-12-04T10:00:00.000Z";
  const base = { time, tool: "POST note", agent: "a", path: "n.md" };
  type Call = typeof base & { reviewKey?: string };
  const first: Call = { ...base };
  const second: Call = { ...base };
  const third: Call = { ...base };
  first.reviewKey = allocateReviewKey(first, []);
  second.reviewKey = allocateReviewKey(second, [first]);
  third.reviewKey = allocateReviewKey(third, [first, second]);
  assert.equal(reviewKeyOf(first), `${time}|n.md`);
  assert.equal(reviewKeyOf(second), `${time}#2|n.md`);
  assert.equal(reviewKeyOf(third), `${time}#3|n.md`);
  assert.equal(new Set([first, second, third].map(reviewKeyOf)).size, 3, "三条调用不再共用结案键");
  assert.deepEqual(parseReviewKey(reviewKeyOf(second)), { time, path: "n.md" });
  assert.deepEqual(parseReviewKey(legacyReviewKey(first)), { time, path: "n.md" });
});

test("migrateReviewKeys：旧调用补写撞键序号，保留已有键且可重复执行", () => {
  const time = "2026-12-04T10:00:00.000Z";
  // 存储顺序为新→旧：最新一条保留原键，更早的同毫秒调用拿 #2。
  const newer = { time, tool: "POST note", agent: "a", path: "n.md" };
  const older = { time, tool: "POST note", agent: "a", path: "n.md" };
  const kept = { time: "2026-12-04T09:00:00.000Z", tool: "POST note", agent: "a", path: "x.md", reviewKey: "custom-key" };
  const data = { toolCalls: [newer, older, kept] } as unknown as Parameters<typeof migrateReviewKeys>[0];
  assert.equal(migrateReviewKeys(data), 2);
  assert.equal(reviewKeyOf(newer), `${time}|n.md`);
  assert.equal(reviewKeyOf(older), `${time}#2|n.md`);
  assert.equal(reviewKeyOf(kept), "custom-key");
  assert.equal(migrateReviewKeys(data), 0, "重复迁移无副作用");
});

test("pendingReviewChanges：按每次调用的 reviewKey 结案，互不连带", () => {
  const time = "2026-12-04T10:00:00.000Z";
  const calls = [
    { time, tool: "POST note", agent: "a", path: "n.md", reviewKey: `${time}|n.md` },
    { time, tool: "POST note", agent: "a", path: "m.md", reviewKey: `${time}#2|m.md` },
  ];
  const reviewed = { [`${time}|n.md`]: "kept" as const };
  assert.deepEqual(pendingReviewChanges(calls, reviewed).map((call) => call.path), ["m.md"]);
});

test("parseTodoPrefix：速记框 #todo 前缀解析日期时间，缺省默认今天", () => {
  // 省略年份的 MM-DD 已过则顺延到下一年，跨年期间测试仍应成立。
  const now = new Date();
  const rolledYear = `${now.getFullYear()}-12-01` < dateKey(now) ? now.getFullYear() + 1 : now.getFullYear();
  assert.deepEqual(parseTodoPrefix("#todo 12-01 15:00 做某某事"), {
    content: "做某某事", date: `${rolledYear}-12-01`, time: "15:00",
  });
  assert.deepEqual(parseTodoPrefix("#todo 2027-01-05 9:30 开会"), {
    content: "开会", date: "2027-01-05", time: "09:30",
  });
  // 中文说法
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  assert.deepEqual(parseTodoPrefix("#todo 明天 下午3点 开会"), {
    content: "开会", date: `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`, time: "15:00",
  });
  assert.equal(parseTodoPrefix("#todo 12月1日 交报告")?.date?.endsWith("-12-01"), true);
  assert.equal(parseTodoPrefix("#todo 早上9点 晨会")?.time, "09:00");
  assert.equal(parseTodoPrefix("#todo 中午12点半 吃饭")?.time, "12:30");
  assert.equal(parseTodoPrefix("#todo 3点半 喝茶")?.time, "03:30");

  const noDate = parseTodoPrefix("#todo 买菜");
  assert.equal(noDate?.content, "买菜");
  assert.equal(noDate?.time, "");
  assert.ok(noDate?.date, "无日期默认今天");
  assert.equal(parseTodoPrefix("普通速记"), null);
  assert.equal(parseTodoPrefix("#todo"), null, "只有前缀无内容按普通速记");
});

test("SETTINGS_SECTIONS：基础区置顶，Agent 目录/黑名单归 Agent 区，键跨区不重复", () => {
  assert.equal(SETTINGS_SECTIONS[0].id, "basics");
  assert.ok(SETTINGS_SECTIONS[0].keys.includes("language"));
  const agent = settingsSection("agent");
  for (const key of ["workLogFolder", "knowledgeFolder", "knowledgeCategories", "deniedFolders", "deniedTags"]) {
    assert.ok(agent.keys.includes(key), `${key} 应归入 Agent 区`);
    assert.ok(!SETTINGS_SECTIONS[0].keys.includes(key), `${key} 不应留在基础区`);
  }
  assert.ok(!agent.keys.includes("agentAllowDelete")); // 死开关已从设置 UI 移除
  assert.deepEqual(settingsSection("backup").keys, [
    "backupEnabled",
    "backupFolder",
    "backupKeep",
    "auditAutoArchive",
    "retentionCalls",
    "retentionSnapshots",
    "retentionMemos",
    "archiveFolder",
  ]);
  const appearance = settingsSection("appearance");
  for (const key of ["showMoonPhase", "showMemoWander", "showPoster", "multiArtStyle", "focusTrackingEnabled", "dailyWordGoal", "layoutDensity", "reducedMotion"]) {
    assert.ok(appearance.keys.includes(key), `${key} 应归入外观与实验区`);
    assert.ok(!SETTINGS_SECTIONS[0].keys.includes(key), `${key} 不应留在基础区`);
  }
  const all = SETTINGS_SECTIONS.flatMap((section) => section.keys);
  assert.equal(new Set(all).size, all.length); // 无一键跨区重复
  assert.throws(() => settingsSection("不存在"));
});

test("lint-i18n：构造违规样本——createEl text 未包裹的中文字面量能被抓到", () => {
  const source = 'contentEl.createEl("h2", { text: "诊断日志" });';
  const violations = findViolations(source, "sample.ts");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 1);
  assert.equal(violations[0].key, "text");
  assert.match(violations[0].snippet, /诊断日志/);
});

test("lint-i18n：t()/tf() 包裹与多行对象写法放行", () => {
  const source = [
    'el.createDiv({ cls: "sd-x", text: t("中文") });',
    "el.createSpan({",
    '  cls: "sd-y",',
    '  text: tf("已记录 {n} 条", { n: 3 }),',
    "});",
    'el.createEl("button", { text: t("取消") });',
  ].join("\n");
  assert.deepEqual(findViolations(source), []);
});

test("lint-i18n：注释中的中文不视为违规，字符串内 // 不被误剥", () => {
  const source = [
    "// 中文行注释：诊断日志",
    "/* 中文块注释\n   第二行 */",
    'el.createDiv({ text: t("中文") }); // 尾随中文注释',
    'const url = "https://example.com/路径";',
    'el.createDiv({ text: url });',
  ].join("\n");
  assert.deepEqual(findViolations(source), []);
  const stripped = stripComments(source);
  assert.match(stripped, /https:\/\/example\.com\/路径/); // 字符串内容保留
  assert.equal(stripped.length, source.length); // 等长替换，行号不漂移
});

test("lint-i18n：模板字符串静态中文算违规，插值内 t() 不误报", () => {
  assert.equal(findViolations("el.createSpan({ text: `+${n} 行` });").length, 1);
  assert.equal(findViolations('el.createDiv({ text: `${t("近")} · ${x}` });').length, 0);
  assert.equal(findViolations('el.createDiv({ text: `Sediment ${v} · ${t("数据只留在本地")}` });').length, 0);
});

test("lint-i18n：?? 回退字面量、cls 与 setPlaceholder 中文算违规；attr/placeholder 属性不在扫描范围", () => {
  assert.equal(findViolations('el.createEl("button", { text: label ?? "采用备份" });').length, 1);
  assert.equal(findViolations('el.createDiv({ cls: "中文类名" });').length, 1);
  assert.equal(findViolations('text.setPlaceholder("中文占位");').length, 1);
  // 范围控制（宁缺毋滥）：title/placeholder 等属性参数不在 text/cls 扫描口径内。
  assert.equal(findViolations('el.createDiv({ attr: { title: "中文提示" } });').length, 0);
  assert.equal(findViolations('el.createEl("input", { placeholder: "中文占位" });').length, 0);
});

test("lint-i18n：i18n-lint-allow 白名单（同行或上一行注释）放行", () => {
  assert.equal(findViolations('el.createDiv({ text: "中文" }); // i18n-lint-allow').length, 0);
  assert.equal(findViolations("// i18n-lint-allow\nel.createDiv({ text: \"中文\" });").length, 0);
  assert.equal(findViolations('el.createDiv({ text: "中文" });').length, 1);
});

test("lint-i18n C1：tf(`模板`) / t(`模板`) 首参模板字面量豁免，裸模板仍算违规", () => {
  assert.equal(findViolations("el.createDiv({ text: tf(`中文 {n}`, { n }) });").length, 0);
  assert.equal(findViolations("el.createDiv({ text: t(`中文`) });").length, 0);
  // 未被 t()/tf() 包裹的模板静态中文仍须被抓到。
  assert.equal(findViolations("el.createSpan({ text: `+${n} 行` });").length, 1);
});

test("lint-i18n C1：白名单 marker 落在字符串字面量内不得自我放行", () => {
  // marker 写进 text 字符串本身（而非注释）——剥离注释后仍在，不能豁免。
  assert.equal(findViolations('el.createDiv({ text: "中文 i18n-lint-allow" });').length, 1);
  // 同行既有注释 marker 又有字符串 marker 时，以注释为准放行。
  assert.equal(findViolations('el.createDiv({ text: "中文" }); // i18n-lint-allow').length, 0);
});

test("lint-i18n：违规行号定位准确（多行源码）", () => {
  const source = 'const a = 1;\n// 注释\nel.createDiv({\n  text: "中文",\n});';
  const violations = findViolations(source);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 4);
});

test("charts：各 SVG 输出带 role=img 与汇总数值的 aria-label", () => {
  const prev = getLocale();
  try {
    setLocale("zh");
    assert.match(barChart([1, 5, 3]), /role="img"/);
    assert.match(barChart([1, 5, 3]), /aria-label="柱状图：3 项，峰值 5"/);
    assert.match(sparkline([2, 7, 4]), /role="img"/);
    assert.match(sparkline([2, 7, 4]), /峰值 7/);
    assert.match(ring(3, 4), /aria-label="环形进度：3 \/ 4"/);
    assert.match(goalRing(50, 200), /aria-label="目标进度：50 \/ 200，25%"/);
  } finally {
    setLocale(prev);
  }
});

test("charts：multiLine 系列标签进入 aria-label；无标签向后兼容", () => {
  const prev = getLocale();
  try {
    setLocale("zh");
    const labeled = multiLine([
      { values: [1, 5], color: "red", label: "新增" },
      { values: [2, 3], color: "gray", label: "移除" },
    ]);
    assert.match(labeled, /role="img"/);
    assert.match(labeled, /新增 峰值 5; 移除 峰值 3/);
    assert.equal((labeled.match(/<polyline /g) ?? []).length, 2);
    // 旧调用方（无 label）不破坏：仍输出 SVG，系列用兜底名。
    const legacy = multiLine([{ values: [1, 2], color: "red" }]);
    assert.match(legacy, /<svg class="sd-chart"/);
    assert.match(legacy, /系列 1 峰值 2/);
  } finally {
    setLocale(prev);
  }
});

test("charts：EN 环境 aria-label 输出英文", () => {
  const prev = getLocale();
  try {
    setLocale("en");
    assert.match(barChart([1, 5]), /aria-label="Bar chart: 2 items, peak 5"/);
    assert.match(
      multiLine([{ values: [4], color: "red", label: "Added" }]),
      /Line chart: Added peak 4/
    );
    assert.match(ring(1, 2), /Ring progress: 1 \/ 2/);
  } finally {
    setLocale(prev);
  }
});

test("charts：ariaLabel 可覆盖默认文案且属性值转义", () => {
  const svg = barChart([1], undefined, [], '自定义 "quoted" & <tag>');
  assert.match(svg, /aria-label="自定义 &quot;quoted&quot; &amp; &lt;tag&gt;"/);
  assert.doesNotMatch(svg, /柱状图/);
});

test("localeFromPersisted：从持久化数据预读语言，非法/缺失回退 auto", () => {
  const prev = getLocale();
  try {
    assert.equal(localeFromPersisted({ settings: { language: "en" } }), "en");
    assert.equal(localeFromPersisted({ settings: { language: "zh" } }), "zh");
    // Node 环境无 window.moment，auto 探测兜底 zh。
    assert.equal(localeFromPersisted({ settings: { language: "auto" } }), "zh");
    assert.equal(localeFromPersisted({ settings: { language: "fr" } }), "zh");
    assert.equal(localeFromPersisted({ settings: {} }), "zh");
    assert.equal(localeFromPersisted({}), "zh");
    assert.equal(localeFromPersisted(null), "zh");
    assert.equal(localeFromPersisted("broken"), "zh");
    assert.equal(localeFromPersisted([1, 2]), "zh");
  } finally {
    setLocale(prev);
  }
});

test("Store.load：EN 预读顺序下启动迁移警告为英文（回归 main.ts onload 契约）", async () => {
  const prev = getLocale();
  try {
    const raw = { version: 99, settings: { language: "en" }, days: {} };
    // main.ts onload 现在先 setLocale(localeFromPersisted(loadData())) 再 store.load()。
    setLocale(localeFromPersisted(raw));
    const store = new Store({ loadData: async () => raw } as unknown as ConstructorParameters<typeof Store>[0]);
    await store.load();
    assert.match(store.migrationWarning ?? "", /Unsupported data version 99/);
    assert.doesNotMatch(store.migrationWarning ?? "", /不支持的数据版本/);
  } finally {
    setLocale(prev);
  }
});

test("Store.load：zh 预读顺序下迁移警告仍为中文", async () => {
  const prev = getLocale();
  try {
    const raw = { version: 99, settings: { language: "zh" } };
    setLocale(localeFromPersisted(raw));
    const store = new Store({ loadData: async () => raw } as unknown as ConstructorParameters<typeof Store>[0]);
    await store.load();
    assert.match(store.migrationWarning ?? "", /不支持的数据版本 99/);
  } finally {
    setLocale(prev);
  }
});

test("aggregateStrata：正常聚合——四类贡献按月求和（focus 取 days.focusMinutes）", () => {
  const source = {
    days: {
      "2026-01-05": day({ wordsAdded: 100, aiWordsAdded: 40, tasksCompleted: 2, focusMinutes: 25 }),
      "2026-01-20": day({ wordsAdded: 50, aiWordsAdded: 10, tasksCompleted: 1 }),
      "2026-02-03": day({ wordsAdded: 70, tasksCompleted: 3, focusMinutes: 25 }),
      "2026-02-10": day({ focusMinutes: 25 }),
    },
  };
  assert.deepEqual(aggregateStrata(source, { from: "2026-01", to: "2026-02" }), [
    { month: "2026-01", human: 150, agent: 50, tasks: 3, focus: 25 },
    { month: "2026-02", human: 70, agent: 0, tasks: 3, focus: 50 },
  ]);
});

test("aggregateStrata：空数据——范围内每月输出全 0，缺 source 字段不抛错", () => {
  assert.deepEqual(aggregateStrata({ days: {} }, { from: "2026-03", to: "2026-05" }), [
    { month: "2026-03", human: 0, agent: 0, tasks: 0, focus: 0 },
    { month: "2026-04", human: 0, agent: 0, tasks: 0, focus: 0 },
    { month: "2026-05", human: 0, agent: 0, tasks: 0, focus: 0 },
  ]);
  assert.deepEqual(aggregateStrata({}, { from: "2026-01", to: "2026-01" }), [
    { month: "2026-01", human: 0, agent: 0, tasks: 0, focus: 0 },
  ]);
});

test("aggregateStrata：跨月/跨年边界——月末月初归各自月份，范围外数据忽略", () => {
  const source = {
    days: {
      "2025-12-31": day({ wordsAdded: 10, tasksCompleted: 1, focusMinutes: 25 }),
      "2026-01-01": day({ wordsAdded: 20, aiWordsAdded: 5, focusMinutes: 50 }),
      "2026-02-15": day({ focusMinutes: 25 }),
      "2025-10-01": day({ wordsAdded: 999 }),
      "2026-03-01": day({ wordsAdded: 888 }),
    },
  };
  const result = aggregateStrata(source, { from: "2025-11", to: "2026-02" });
  assert.deepEqual(result.map((m) => m.month), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(result[0], { month: "2025-11", human: 0, agent: 0, tasks: 0, focus: 0 });
  assert.deepEqual(result[1], { month: "2025-12", human: 10, agent: 0, tasks: 1, focus: 25 });
  assert.deepEqual(result[2], { month: "2026-01", human: 20, agent: 5, tasks: 0, focus: 50 });
  assert.deepEqual(result[3], { month: "2026-02", human: 0, agent: 0, tasks: 0, focus: 25 });
});

test("aggregateStrata：缺字段/脏数据——null、NaN、负数、非法日键一律按 0 或跳过", () => {
  const source = {
    days: {
      "2026-01-01": { wordsAdded: 30, focusMinutes: Number.NaN },
      "2026-01-02": null,
      "2026-01-03": { wordsAdded: Number.NaN, aiWordsAdded: -5, tasksCompleted: "2" as unknown as number, focusMinutes: -25 },
      "2026-01-04": { wordsAdded: 10, aiWordsAdded: undefined, tasksCompleted: undefined, focusMinutes: undefined },
      "not-a-date": { wordsAdded: 100 },
      // B2：完整 YYYY-MM-DD 校验——月/日越界或不补零的键不得按月前缀混入归桶。
      "2026-1-05": { wordsAdded: 100, focusMinutes: 100 },
      "2026-01-5": { wordsAdded: 100, focusMinutes: 100 },
      "2026-01-00": { wordsAdded: 100, focusMinutes: 100 },
      "2026-01-32": { wordsAdded: 100, focusMinutes: 100 },
      "2026-13-01": { wordsAdded: 100, focusMinutes: 100 },
      "2026-00-01": { wordsAdded: 100, focusMinutes: 100 },
    },
  };
  assert.deepEqual(aggregateStrata(source, { from: "2026-01", to: "2026-01" }), [
    { month: "2026-01", human: 40, agent: 0, tasks: 2, focus: 0 },
  ]);
});

test("aggregateStrata：focus 层以 days.focusMinutes 为口径——不受 focusSessions 500 条截断影响", () => {
  // 重度用户场景：focusSessions 列表只保留最近 500 条（store.addFocusSession 截断），
  // 早期月份会话已被丢弃，但 days.focusMinutes 与番茄钟落账同源、永不截断。
  const source = {
    days: {
      "2026-01-01": day({ focusMinutes: 25 }),
      "2026-01-02": day({ focusMinutes: 50 }),
      "2026-01-03": day({ focusMinutes: 0 }),
    },
  };
  const [jan] = aggregateStrata(source, { from: "2026-01", to: "2026-01" });
  assert.equal(jan.focus, 75, "focus 层必须等于 days.focusMinutes 之和，而非（可能截断的）会话列表");
});

test("listMonths：非法格式或 reversed 范围返回空；单月范围含两端", () => {
  assert.deepEqual(listMonths({ from: "2026-01", to: "2026-03" }), ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(listMonths({ from: "2026-02", to: "2026-02" }), ["2026-02"]);
  assert.deepEqual(listMonths({ from: "2026-03", to: "2026-01" }), []);
  assert.deepEqual(listMonths({ from: "2026-13", to: "2027-01" }), []);
  assert.deepEqual(listMonths({ from: "2026-00", to: "2026-02" }), []);
  assert.deepEqual(listMonths({ from: "2026-1", to: "2026-02" }), []);
  assert.deepEqual(aggregateStrata({ days: {} }, { from: "bad", to: "2026-01" }), []);
});

test("recentStrataRange：最近 n 个月含当月，跨年正确，n<1 兜底 1", () => {
  assert.deepEqual(recentStrataRange(12, new Date(2026, 0, 15)), { from: "2025-02", to: "2026-01" });
  assert.deepEqual(recentStrataRange(3, new Date(2026, 10, 20)), { from: "2026-09", to: "2026-11" });
  assert.deepEqual(recentStrataRange(1, new Date(2026, 5, 1)), { from: "2026-06", to: "2026-06" });
  assert.deepEqual(recentStrataRange(0, new Date(2026, 5, 1)), { from: "2026-06", to: "2026-06" });
});

test("aggregateStrata：纯函数——不修改输入数据", () => {
  const source = {
    days: { "2026-01-01": day({ wordsAdded: 10, focusMinutes: 25 }) },
  };
  const snapshot = JSON.stringify(source);
  aggregateStrata(source, { from: "2026-01", to: "2026-02" });
  assert.equal(JSON.stringify(source), snapshot);
});

test("isAgentTodoMemo：待办/徽章/摘要共用口径，排除已归档与已转任务", () => {
  const memo = { tags: ["to-agent"], converted: false, archived: false } as MemoRecord;
  assert.equal(isAgentTodoMemo(memo), true);
  assert.equal(isAgentTodoMemo({ ...memo, archived: true }), false, "归档后不再算待办");
  assert.equal(isAgentTodoMemo({ ...memo, converted: true }), false, "已转任务不再算待办");
  assert.equal(isAgentTodoMemo({ ...memo, tags: ["other"] }), false);
  assert.equal(isAgentTodoMemo({ ...memo, archived: undefined }), true, "旧数据缺 archived 视为未归档");
});

test("capturedPortion：≥200 词才算大段捕获，短写入不计捕获", () => {
  assert.equal(capturedPortion(0), 0);
  assert.equal(capturedPortion(199), 0);
  assert.equal(capturedPortion(200), 200);
  assert.equal(capturedPortion(1234), 1234);
});

test("summarizeContribution：概览按贡献分聚合，不受其它指标影响", () => {
  const days: Record<string, ReturnType<typeof day>> = {
    "2026-11-01": day({ contribution: 0, focusMinutes: 25 }),
    "2026-11-02": day({ contribution: 40, focusMinutes: 0 }),
    "2026-11-03": day({ contribution: 120, focusMinutes: 50 }),
  };
  const summary = summarizeContribution(["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"], (key) => days[key]?.contribution ?? 0);
  assert.equal(summary.total, 160);
  assert.equal(summary.active, 2, "只有贡献分 > 0 才算活跃");
  assert.equal(summary.bestKey, "2026-11-03");
  assert.equal(summary.bestValue, 120);
  assert.equal(summary.mean, 40); // 160 / 4，含空天
  const empty = summarizeContribution([], () => 0);
  assert.deepEqual(empty, { total: 0, active: 0, bestKey: null, bestValue: 0, mean: 0 });
});

test("narrowedChartDays：图表缩窗仅在 0 < 图表天数 < 区间天数时提示真实窗口", () => {
  assert.equal(narrowedChartDays(14, 365), 14);
  assert.equal(narrowedChartDays(14, 30), 14);
  assert.equal(narrowedChartDays(7, 7), null, "7 天区间不会缩窗");
  assert.equal(narrowedChartDays(365, 365), null);
  assert.equal(narrowedChartDays(0, 365), null);
  assert.equal(narrowedChartDays(Number.NaN, 365), null);
});

test("buildWeeklyReview：流水达到 500 条上限时标注可能少算", () => {
  const store = {
    settings: settings(),
    data: {
      toolCalls: Array.from({ length: 500 }, (_, i) => ({
        time: new Date().toISOString(),
        tool: "GET /stats",
        agent: "qoder",
        path: "",
        seq: i,
      })),
      writeDecisions: [],
      pendingWrites: [],
    },
    getDay: () => day({ contribution: 0 }),
  } as never;
  const md = buildWeeklyReview(store, new Date());
  assert.match(md, /500/);
  assert.match(md, /500 条|500 entries/);
});

test("A1：addMemo/delegateTask 的日记目标路径过完整门禁（黑名单/白名单/confirm 前置）", async () => {
  // auto 档 + 黑名单 daily：速记与转 Agent 都必须 403，且不产生任何副作用。
  const denied = fakeAgentPlugin({ deniedFolders: DEFAULT_SETTINGS.dailyNoteFolder }, { data: { memos: [] } });
  await assert.rejects(denied.api.addMemo("灵感", []), (error) => {
    const apiError = asApiError(error);
    assert.equal(apiError.code, "FORBIDDEN");
    assert.match(apiError.message, /daily/);
    return true;
  });
  await assert.rejects(denied.api.delegateTask("notes/a.md", 2), (error) => asApiError(error).code === "FORBIDDEN");
  assert.equal(denied.calls.delegate.length, 0, "越权不得触达 tasks.delegate");

  // 白名单不含 daily：fail-closed，同样 403。
  const allowlist = fakeAgentPlugin({ agentAccessMode: "allowlist", agentAllowedFolders: "知识", agentAllowRead: true });
  await assert.rejects(allowlist.api.addMemo("灵感", []), (error) => asApiError(error).code === "FORBIDDEN");

  // confirm 档：门禁先于挂起，越权不产生待审项。
  const confirm = fakeConfirmPlugin({ agentWorkMode: "confirm", deniedFolders: DEFAULT_SETTINGS.dailyNoteFolder });
  await assert.rejects(confirm.api.addMemo("灵感", []), (error) => asApiError(error).code === "FORBIDDEN");
  assert.equal(confirm.pendingWrites.length, 0, "越权速记不得转挂起");

  // 默认设置（daily 可写）不受影响：confirm 挂起、bypass 直通。
  const ok = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const held = (await ok.api.addMemo("灵感一条", ["idea"])) as HoldResult;
  assert.ok(pendingIdOf(held));
  const direct = fakeAgentPlugin({}, { plugin: { memos: { add: async () => ({ id: "m1" }) } } });
  await assert.doesNotReject(direct.api.addMemo("灵感", [], undefined, undefined, true));
});

test("A1：confirm 采纳重放同样过门禁——挂起后收紧黑名单则采纳被拒且保留待审项", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const held = (await ctx.api.addMemo("灵感一条", [])) as HoldResult;
  const id = pendingIdOf(held);
  // 挂起之后用户收紧权限：重放必须按当前设置重新校验，而不是信任挂起时的快照。
  ctx.store.settings.deniedFolders = DEFAULT_SETTINGS.dailyNoteFolder;
  await assert.rejects(ctx.api.approvePendingWrite(id), (error) => asApiError(error).code === "FORBIDDEN");
  assert.equal(ctx.pendingWrites.length, 1, "重放失败不得丢弃待审项");
  assert.equal(ctx.store.data.memos.length, 0, "重放被拒不得落盘");
});

test("A2：delegateTask 目标行不存在返回 404 NOT_FOUND；load 过滤 args 畸形的 pendingWrites", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "- [ ] 真实任务\n" });
  await assert.rejects(ctx.api.delegateTask("notes/a.md", 99), (error) => {
    const apiError = asApiError(error);
    assert.equal(apiError.code, "NOT_FOUND");
    assert.equal(apiError.status, 404);
    assert.match(apiError.message, /找不到待办：notes\/a\.md:99/);
    return true;
  });
  assert.equal(ctx.pendingWrites.length, 0, "404 不得转挂起");

  // 迁移过滤：args 非对象（null/字符串/数组/缺失）的条目会让采纳重放抛裸 TypeError，load 时剔除。
  const valid = {
    id: "ok-1", path: "notes/a.md", tool: "write_note",
    request: { kind: "write_note", args: { path: "notes/a.md", content: "x", mode: "create" } },
  };
  const raw = {
    version: 1,
    pendingWrites: [
      valid,
      { ...valid, id: "bad-null", request: { kind: "write_note", args: null } },
      { ...valid, id: "bad-str", request: { kind: "write_note", args: "oops" } },
      { ...valid, id: "bad-missing", request: { kind: "write_note" } },
      { ...valid, id: "bad-array", request: { kind: "write_note", args: [1] } },
      "not-an-object",
    ],
  };
  const { vault } = fakeVault();
  const { plugin } = fakePluginWith(vault, raw);
  const store = new Store(plugin);
  await store.load();
  assert.deepEqual(store.data.pendingWrites.map((item) => item.id), ["ok-1"]);
});

test("A3：restoreDataBackup 三态语义——此前无数据 none / 副本写失败中止恢复", async () => {
  const backupName = "data-2026-11-19-0800.json";
  const backupContent = JSON.stringify({ version: 1, days: { "2026-11-19": { wordsAdded: 42 } }, memos: [] });

  // 全新安装（loadData 为 null）：无需恢复副本，明确返回 none 而非歧义空串。
  const fresh = fakeVault([{ path: `Sediment/backups/${backupName}`, mtime: 200, size: backupContent.length }]);
  fresh.written.push([`Sediment/backups/${backupName}`, backupContent]);
  const freshCtx = fakePluginWith(fresh.vault, null);
  const freshStore = new Store(freshCtx.plugin);
  await freshStore.load();
  const none = await freshStore.restoreDataBackup(backupName);
  assert.deepEqual(none, { recoveryPath: "", recovery: "none" });
  assert.equal(freshStore.getDay("2026-11-19").wordsAdded, 42, "none 分支仍须完成恢复");

  // 副本写失败：没有回退保险就不能覆盖当前数据，恢复必须中止并抛错（不静默）。
  const failing = fakeVault([{ path: `Sediment/backups/${backupName}`, mtime: 200, size: backupContent.length }]);
  failing.written.push([`Sediment/backups/${backupName}`, backupContent]);
  const failCtx = fakePluginWith(failing.vault, { version: 1, days: {} });
  const failStore = new Store(failCtx.plugin);
  await failStore.load();
  failing.vault.adapter.write = async () => { throw new Error("permission denied"); };
  const diagnosticCalls: string[] = [];
  const originalLog = failStore.logDiagnostic.bind(failStore);
  failStore.logDiagnostic = (category: string, message: string, detail?: string, schedule?: boolean) => {
    diagnosticCalls.push(message);
    originalLog(category as Parameters<typeof originalLog>[0], message, detail, schedule);
  };
  const originalError = console.error;
  let logged = 0;
  console.error = () => { logged += 1; };
  try {
    await assert.rejects(
      () => failStore.restoreDataBackup(backupName),
      /恢复副本创建失败，已中止恢复/
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(logged > 0, "副本失败必须 console.error");
  assert.ok(diagnosticCalls.some((m) => m.includes("恢复副本创建失败")), "副本失败必须进诊断列表");
  assert.equal(failStore.getDay("2026-11-19").wordsAdded, 0, "failed 分支不得覆盖当前数据");
});

test("A4：保存持续失败时 Notice 60 秒节流，console 与诊断每次都记", async () => {
  const { vault } = fakeVault();
  const plugin = {
    loadData: async () => null,
    saveData: async () => { throw new Error("disk full"); },
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  // 全局 console.error / noticeMessages 会被其他 Store 实例的异步 save 污染，
  // 用该 store 自己的诊断计数和节流时间戳做隔离断言。
  const originalError = console.error;
  let logged = 0;
  console.error = (message?: unknown) => { if (String(message).includes("保存 data.json 失败")) logged += 1; };
  const noticeAt = (): number => (store as unknown as { lastSaveNoticeAt: number }).lastSaveNoticeAt;
  try {
    await store.save();
    const firstNoticeAt = noticeAt();
    await store.save();
    await store.save();
    assert.ok(firstNoticeAt > 0, "失败要弹一次 Notice");
    assert.equal(noticeAt(), firstNoticeAt, "60 秒窗口内不重复弹 Notice（节流）");
  } finally {
    console.error = originalError;
  }
  assert.ok(logged >= 3, "每次失败都要 console.error");
  assert.equal(store.data.diagnostics.filter((d) => d.message.includes("保存 data.json 失败")).length, 3, "每次失败都要进该 store 的诊断");
});

test("第 7 项：logError——console.error + 诊断 sink（不触发调度保存），sink 缺失不抛", () => {
  const records: Array<{ category: string; message: string; detail?: string; schedule?: boolean }> = [];
  const sink = {
    logDiagnostic: (category: string, message: string, detail?: string, schedule?: boolean) => {
      records.push({ category, message, detail, schedule });
    },
  };
  const originalError = console.error;
  let logged = 0;
  console.error = () => { logged += 1; };
  try {
    logError(sink, "保存失败", new Error("disk full"), "storage");
    logError(null, "启动早期错误", "boom");
    logError(undefined, "启动早期错误 2", new Error("x"), "migration");
  } finally {
    console.error = originalError;
  }
  assert.equal(logged, 3);
  assert.equal(records.length, 1);
  assert.equal(records[0].category, "storage");
  assert.equal(records[0].message, "保存失败");
  assert.equal(records[0].detail, "disk full");
  assert.equal(records[0].schedule, false, "失败路径不得再触发调度保存，避免保存风暴");
});

test("第 5 项：sanitizeServerError——业务错误白名单透传，内部错误脱敏", () => {
  assert.equal(sanitizeServerError(new Error("笔记已存在：a.md")), "笔记已存在：a.md");
  assert.equal(sanitizeServerError(new Error("版本冲突：a.md 已被修改")), "版本冲突：a.md 已被修改");
  assert.equal(sanitizeServerError(new Error("访问被拒绝：daily/x.md")), "访问被拒绝：daily/x.md");
  assert.equal(sanitizeServerError(new Error("速记 m1 不是待办任务")), "速记 m1 不是待办任务");
  const masked = sanitizeServerError(new Error("ENOENT: /home/user/secret/data.json"));
  assert.ok(!masked.includes("/home/user"), "内部错误不得泄漏路径等细节");
  assert.match(masked, /内部错误/);
  assert.match(sanitizeServerError("裸字符串错误"), /内部错误/);
});

test("第 5 项：AgentServer HTTP 契约——仅 Authorization 头鉴权、?token= 失效、413、400 非法 URL", async () => {
  const port = await freePort();
  const diagnostics: Array<{ category: string; message: string }> = [];
  const plugin = {
    store: {
      settings: { agentServerEnabled: true, agentServerPort: port, agentServerToken: "unit-token" },
      logDiagnostic: (category: string, message: string) => { diagnostics.push({ category, message }); },
      toolCalls: [] as Array<Record<string, unknown>>,
      dropToolCall: (call: Record<string, unknown>) => {
        const index = (plugin.store as any).toolCalls.indexOf(call);
        if (index >= 0) (plugin.store as any).toolCalls.splice(index, 1);
      },
    },
    agentApi: {
      logToolCall: (tool: string, agent: string, path: string) => {
        const record = { time: new Date().toISOString(), tool, agent, path };
        (plugin.store as any).toolCalls.unshift(record);
        return record;
      },
      callMeta: (tool: string, agent: string, call: any) => ({ tool, agent, call }),
    },
    manifest: { version: "0.9.7" },
  } as unknown as ConstructorParameters<typeof AgentServer>[0];
  const server = new AgentServer(plugin);
  await server.applySettings();
  try {
    const host = "Host: 127.0.0.1\r\nConnection: close\r\n";
    // 无令牌 → 401，并记安全诊断。
    const noToken = await rawHttp(port, `GET /health HTTP/1.1\r\n${host}\r\n`);
    assert.match(noToken, /^HTTP\/1\.1 401/);
    assert.ok(diagnostics.some((d) => d.category === "security" && d.message.includes("鉴权失败")));

    // ?token= 查询串已移除：即使值正确也 401（避免令牌落入日志/代理缓存）。
    const queryToken = await rawHttp(port, `GET /health?token=unit-token HTTP/1.1\r\n${host}\r\n`);
    assert.match(queryToken, /^HTTP\/1\.1 401/);

    // Authorization: Bearer 头 → 200。
    const headerToken = await rawHttp(port, `GET /health HTTP/1.1\r\n${host}Authorization: Bearer unit-token\r\n\r\n`);
    assert.match(headerToken, /^HTTP\/1\.1 200/);
    assert.match(headerToken, /"ok":true/);

    // 非法请求 URL → 400 INVALID_URL，而不是未捕获异常断连。
    const badUrl = await rawHttp(port, `GET //[bad HTTP/1.1\r\n${host}\r\n`);
    assert.match(badUrl, /^HTTP\/1\.1 400/);
    assert.match(badUrl, /INVALID_URL/);

    // 超过 1MB 的请求体 → 413 PAYLOAD_TOO_LARGE。
    const body = JSON.stringify({ path: "a.md", content: "x".repeat(1_100_000) });
    const tooLarge = await rawHttp(
      port,
      `POST /note HTTP/1.1\r\n${host}Authorization: Bearer unit-token\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
    );
    assert.match(tooLarge, /^HTTP\/1\.1 413/);
    assert.match(tooLarge, /PAYLOAD_TOO_LARGE/);

    // 写请求返回 400（非法 mode）时，已入队的审计行必须撤回（F4）。
    const badModeBody = JSON.stringify({ path: "a.md", content: "x", mode: "nonsense" });
    const badMode = await rawHttp(
      port,
      `POST /note HTTP/1.1\r\n${host}Authorization: Bearer unit-token\r\nContent-Type: application/json\r\nContent-Length: ${badModeBody.length}\r\n\r\n${badModeBody}`
    );
    assert.match(badMode, /^HTTP\/1\.1 400/);
    assert.match(badMode, /INVALID_MODE/);

    assert.equal(
      (plugin.store as any).toolCalls.length,
      0,
      "GET / 401 / 400 / 413 / 404 / 写请求失败 都不得留下审计行"
    );
  } finally {
    await server.stop();
  }
});

test("B3：escapeAttr 导出复用——& < > 双引号全量转义", () => {
  assert.equal(escapeAttr('a&b<c>d"e'), "a&amp;b&lt;c&gt;d&quot;e");
  assert.equal(escapeAttr(""), "");
});


test("速记漫步分词：CJK 按 Unicode 脚本属性取二元词，扩展区生僻字不漏且不拆代理对", () => {
  const tokens = memoWalkTokens("𠮷野家的配置 MCP");
  assert.ok(tokens.includes("𠮷野"), "扩展 B 区汉字应参与二元切分");
  assert.ok(tokens.includes("野家"));
  assert.ok(tokens.includes("配置"));
  assert.ok(tokens.includes("mcp"), "拉丁词仍按整词入列");
  const lone = tokens.filter((token) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(token));
  assert.deepEqual(lone, [], "切分不得把代理对拆成孤立代理项");
  assert.ok(!memoWalkTokens("你好").includes("你"), "单字不成二元词（保持既有漫步排序口径）");
});

// ── 第二批修正：审计与回退闭环 / 预览截断二次确认 / 空状态文案 ──────────

import { knowledgeTree, openKnowledge } from "../../src/features/knowledge-tree";
import { scanAgentState } from "../../src/views/dashboard/scan-cache";
import { renderKnowledgeState } from "../../src/views/dashboard/sections/insights-summary";

test("知识树保留子目录及第 81 篇之后的分类，排除日志和同名前缀", () => {
  const files = Array.from({ length: 81 }, (_, i) => ({ path: "kb/项目/A/" + i + ".md" }));
  files.push({path:"kb/方法/test.md"}, {path:"kb/note.md"}, {path:"agent-logs/log.md"}, {path:"kb-old/a.md"});
  const tree = knowledgeTree(files as never, "kb/");
  assert.equal(tree.count, 83);
  assert.equal(tree.children.get("项目")?.children.get("A")?.count, 81);
  assert.equal(tree.children.get("方法")?.count, 1);
  assert.equal(tree.files.length, 1);
  assert.equal(knowledgeTree(files as never, "").count, 0);
});

test("知识跳转按精确路径打开后定位文件树，资源管理器关闭时仍打开", async () => {
  const file = { path: "kb/项目/a#b.md" };
  const log: string[] = [];
  const leaf = { view: {} };
  const app = { vault: { getFileByPath: () => file }, workspace: {
    getLeaf: () => ({ openFile: (f: typeof file) => { log.push("open:" + f.path); } }),
    getLeavesOfType: () => [leaf],
    revealLeaf: () => { log.push("show"); leaf.view = { revealInFolder: (f: typeof file) => log.push("locate:" + f.path) }; },
  } };
  await openKnowledge(app as never, file.path);
  app.workspace.getLeavesOfType = () => [];
  await openKnowledge(app as never, file.path);
  assert.deepEqual(log, ["open:" + file.path, "show", "locate:" + file.path, "open:" + file.path]);
});

test("知识地层仅列知识目录，按修改时间分页并可按分类打开原文件", () => {
  const root = fakeEl();
  const files = Array.from({length: 8}, (_, i) => ({ path: "kb/" + (i ? "project" : "other") + "/" + i + ".md", mtime: i + 1 }));
  files.push({ path: "kb-old/other/skip.md", mtime: 100 });
  let opened = "";
  renderKnowledgeState({
    plugin: { store: { settings: { knowledgeFolder: "kb" } }, app: { vault: { getFileByPath: (path: string) => ({ path }) }, workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: (file: { path: string }) => { opened = file.path; } }) } } },
    agentScan: () => scanAgentState({
      store: { settings: { knowledgeFolder: "kb" } },
      app: { vault: { getMarkdownFiles: () => files.map(f => ({ path: f.path, stat: f })) },
        metadataCache: { getFileCache: () => null } },
    } as never),
  } as never, root as never);
  const links = () => collectFake(root).filter(el => el.classes.has("sd-note-link"));
  assert.equal(links().length, 6);
  links()[0].onclick?.();
  assert.equal(opened, "kb/project/7.md");
  collectFake(root).find(el => el.text === "加载更多")?.onclick?.();
  assert.equal(links().length, 8);
  const select = collectFake(root).find(el => el.tag === "select") as FakeEl & { onchange(): void };
  select.value = "other";
  select.onchange();
  assert.equal(links().length, 1);
  links()[0].onclick?.();
  assert.equal(opened, "kb/other/0.md");
});

interface FakeEl {
  tag: string;
  text: string;
  /** input / select 的当前值；渲染层会直接读它做过滤，缺省会抛 TypeError。 */
  value: string;
  classes: Set<string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  onclick: (() => void) | null;
  disabled: boolean;
  createEl(tag: string, info?: unknown, cb?: (el: FakeEl) => void): FakeEl;
  createDiv(info?: unknown, cb?: (el: FakeEl) => void): FakeEl;
  createSpan(info?: unknown, cb?: (el: FakeEl) => void): FakeEl;
  addClass(...names: string[]): void;
  toggleClass(name: string, on: boolean): void;
  setAttribute(name: string, value: string): void;
  setText(value: string): void;
  empty(): void;
  addEventListener(): void;
  querySelectorAll(selector: string): FakeEl[];
  hide(): void;
  show(): void;
}

function collectFake(root: FakeEl): FakeEl[] {
  const out: FakeEl[] = [];
  for (const child of root.children) out.push(child, ...collectFake(child));
  return out;
}

function applyFakeInfo(el: FakeEl, info: unknown): void {
  if (!info) return;
  if (typeof info === "string") {
    el.addClass(info);
    return;
  }
  const o = info as { text?: string | number | boolean; cls?: string | string[]; attr?: Record<string, string> };
  if (o.cls) el.addClass(...(Array.isArray(o.cls) ? o.cls : [o.cls]));
  if (o.text !== undefined) el.text = String(o.text);
  if (o.attr) Object.assign(el.attrs, o.attr);
}

function fakeEl(tag = "div"): FakeEl {
  const el: FakeEl = {
    tag,
    text: "",
    value: "",
    classes: new Set<string>(),
    attrs: {},
    children: [],
    onclick: null,
    disabled: false,
    createEl(childTag, info, cb) {
      const child = fakeEl(childTag);
      applyFakeInfo(child, info);
      el.children.push(child);
      cb?.(child);
      return child;
    },
    createDiv(info, cb) { return el.createEl("div", info, cb); },
    createSpan(info, cb) { return el.createEl("span", info, cb); },
    addClass(...names) { for (const name of names) el.classes.add(name); },
    toggleClass(name, on) { if (on) el.classes.add(name); else el.classes.delete(name); },
    setAttribute(name, value) { el.attrs[name] = value; },
    setText(value) { el.text = value; el.children = []; },
    empty() { el.text = ""; el.children = []; },
    addEventListener() {},
    querySelectorAll(selector) { return collectFake(el).filter((node) => node.tag === selector); },
    hide() {},
    show() {},
  };
  return el;
}

function fakeTexts(root: FakeEl): string[] {
  return [root.text, ...collectFake(root).map((node) => node.text)].filter((value) => value.length > 0);
}

function fakeButton(root: FakeEl, text: string): FakeEl | undefined {
  return collectFake(root).find((node) => node.tag === "button" && node.text === text);
}

const flushMicro = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** 临时接管 Modal.open：ConfirmModal 直接按给定结果结算，避免测试卡在未落定的 Promise。 */
function withConfirm(result: boolean, run: () => Promise<void> | void): Promise<void> {
  const original = Modal.prototype.open;
  Modal.prototype.open = function patched(this: { finish?: (value: boolean) => void }) {
    if (typeof this.finish === "function") this.finish(result);
  } as typeof Modal.prototype.open;
  return Promise.resolve(run()).finally(() => {
    Modal.prototype.open = original;
  });
}

function makeAuditPlugin(
  tmp: string,
  options: {
    snapshots: Array<{ id: string; path: string }>;
    decisions?: Array<Record<string, unknown>>;
    enableAuditSnapshot?: boolean;
    files?: Record<string, string>;
  }
) {
  const dir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
  fs.mkdirSync(dir, { recursive: true });
  const contents = new Map<string, string>(Object.entries(options.files ?? {}));
  const decisions = [...(options.decisions ?? [])];
  const backups: string[] = [];
  const vault = {
    configDir: ".obsidian",
    adapter: { getFullPath: (p: string) => path.join(tmp, p) },
    getAbstractFileByPath: (p: string) => (contents.has(p) ? new TFileWithPath(p) : null),
    read: async (f: { path: string }) => contents.get(f.path) ?? "",
    process: async (f: { path: string }, cb: (data: string) => string) => {
      contents.set(f.path, cb(contents.get(f.path) ?? ""));
    },
    create: async (p: string, c: string) => {
      contents.set(p, c);
      return new TFileWithPath(p);
    },
    createFolder: async () => {},
  };
  const store = {
    data: {
      snapshots: options.snapshots,
      writeDecisions: decisions,
      toolCalls: [],
      reviewedChanges: {},
      pendingWrites: [],
    },
    settings: settings({ enableAuditSnapshot: options.enableAuditSnapshot ?? true }),
    recordWriteDecision: (record: Record<string, unknown>) => { decisions.unshift(record); },
    reviewChange: () => {},
  };
  const plugin = {
    app: { vault, workspace: { openLinkText: async () => {} } },
    store,
    agentApi: {
      backupNote: (_p: string, content: string) => {
        backups.push(content);
        return "rollback-1";
      },
    },
  };
  return { plugin, vault, store, contents, backups, dir };
}

test("空状态文案按工作模式切换：auto / readonly 不再宣称写入在此待审", () => {
  assert.equal(agentEmptyHint("auto"), t("自动执行档下写入直接落盘，不会进入待审"));
  assert.equal(agentEmptyHint("readonly"), t("只读档下 Agent 不能写入，这里不会有待审内容。"));
  assert.equal(agentEmptyHint("confirm"), t("Agent 写入会在这里等待你的审查。"));
  assert.equal(agentEmptyHint("draft"), t("Agent 写入会在这里等待你的审查。"));
});

test("预览截断：DiffModal 顶部明示超限，采纳前必须二次确认", async () => {
  let kept = 0;
  const modal = new DiffModal(
    {} as never,
    "标题",
    "旧\n",
    "新\n",
    undefined,
    () => { kept += 1; },
    undefined,
    undefined,
    { after: true }
  );
  const content = fakeEl("div");
  (modal as unknown as { contentEl: unknown }).contentEl = content;
  (modal as unknown as { containerEl: unknown }).containerEl = fakeEl("div");
  modal.onOpen();
  assert.ok(
    fakeTexts(content).some((text) => text.includes("内容超过 256KB，仅预览前 256KB；采纳将落盘完整内容")),
    "超限预览必须在顶部明示"
  );
  const keep = collectFake(content).find((node) => node.tag === "button" && node.classes.has("mod-cta"));
  assert.ok(keep, "必须渲染采纳按钮");
  await withConfirm(false, async () => {
    keep.onclick?.();
    await flushMicro();
  });
  assert.equal(kept, 0, "二次确认取消时不得采纳");
  await withConfirm(true, async () => {
    keep.onclick?.();
    await flushMicro();
  });
  assert.equal(kept, 1, "二次确认通过后才采纳");
});

test("未超限的预览不弹二次确认", async () => {
  let kept = 0;
  const modal = new DiffModal({} as never, "标题", "旧\n", "新\n", undefined, () => { kept += 1; });
  const content = fakeEl("div");
  (modal as unknown as { contentEl: unknown }).contentEl = content;
  (modal as unknown as { containerEl: unknown }).containerEl = fakeEl("div");
  modal.onOpen();
  const keep = collectFake(content).find((node) => node.tag === "button" && node.classes.has("mod-cta"));
  keep?.onclick?.();
  await flushMicro();
  assert.equal(kept, 1, "未超限直接采纳");
});

/** 桩记录了全部已构造弹窗；这里按类型筛出 DiffModal，用于断言调用点传了什么构造参数。 */
function createdDiffModals(): DiffModal[] {
  const stubPath = path.resolve(process.cwd(), "tests", "obsidian-stub.cjs");
  const stub = require.cache[stubPath]?.exports as { createdModals?: unknown[] } | undefined;
  return (stub?.createdModals ?? []).filter((item): item is DiffModal => item instanceof DiffModal);
}

function truncationOf(modal: DiffModal): { before?: boolean; after?: boolean } | undefined {
  return (modal as unknown as { truncation?: { before?: boolean; after?: boolean } }).truncation;
}

/** 只够跑 renderPendingWrites 的假视图：待审队列 + 分页计数 + 重绘。 */
function pendingView(pending: PendingWriteRecord[]): Record<string, unknown> {
  return {
    plugin: {
      store: { data: { pendingWrites: pending } },
      agentApi: {},
      app: { vault: {}, workspace: { openLinkText: async () => {} } },
    },
    pendingShown: 20,
    render: () => {},
  };
}

test("待审单条预览：超限记录必须把截断标注传给 DiffModal（否则顶部不明示、采纳前也不二次确认）", () => {
  const before = createdDiffModals().length;
  const root = fakeEl("div");
  renderPendingWrites(
    pendingView([pendingRecord({ beforeTruncated: true, afterTruncated: true })]) as never,
    root as never
  );
  fakeButton(root, t("预览并审批"))?.onclick?.();
  const modals = createdDiffModals();
  assert.equal(modals.length, before + 1, "点击预览应新建一个 DiffModal");
  assert.deepEqual(truncationOf(modals[modals.length - 1]), { before: true, after: true });
});

test("Truncated batch proposals require individual review", () => {
  const request = { kind: "write_note", args: { path: "notes/a.md", mode: "overwrite" } };
  const before = createdDiffModals().length;
  const root = fakeEl("div");
  renderPendingWrites(
    pendingView([
      pendingRecord({ id: "pw-1", request, after: "第一版", beforeTruncated: true }),
      pendingRecord({ id: "pw-2", request, after: "第二版", afterTruncated: true }),
    ]) as never,
    root as never
  );
  assert.ok(!fakeButton(root, tf("批量预览并审批({n})", { n: 2 })), "Truncated batch must not expose a merged approval");
  fakeButton(root, t("预览并审批"))?.onclick?.();
  const modals = createdDiffModals();
  assert.equal(modals.length, before + 1);
  assert.ok(truncationOf(modals[modals.length - 1])?.before || truncationOf(modals[modals.length - 1])?.after);
});

test("时间线待审预览：只读弹窗也要标出截断，避免把不全的预览当成全文", () => {
  const before = createdDiffModals().length;
  const view = {
    plugin: {
      store: {
        data: {
          toolCalls: [],
          pendingWrites: [
            pendingRecord({ time: new Date().toISOString(), beforeTruncated: true, afterTruncated: true }),
          ],
          writeDecisions: [],
          snapshots: [],
          reviewedChanges: {},
        },
        settings: {},
      },
      app: { vault: {}, workspace: { openLinkText: async () => {} } },
    },
    render: () => {},
  };
  const root = fakeEl("div");
  renderChangeTimeline(view as never, root as never);
  fakeButton(root, t("查看差异"))?.onclick?.();
  const modals = createdDiffModals();
  assert.equal(modals.length, before + 1, "点击查看差异应新建一个 DiffModal");
  assert.deepEqual(truncationOf(modals[modals.length - 1]), { before: true, after: true });
});

test("变更历史每行用自己那次变更的快照回退，同路径两次变更互不串", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-row-"));
  try {
    const h = makeAuditPlugin(tmp, {
      snapshots: [
        { id: "snap-2", path: "notes/a.md" },
        { id: "snap-1", path: "notes/a.md" },
      ],
      decisions: [
        { id: "d2", pendingId: "pw-2", decision: "approved", snapshotId: "snap-2", path: "notes/a.md" },
        { id: "d1", pendingId: "pw-1", decision: "approved", snapshotId: "snap-1", path: "notes/a.md" },
      ],
      files: { "notes/a.md": "当前内容\n" },
    });
    fs.writeFileSync(path.join(h.dir, "snap-1"), "第一次写入前\n", "utf8");
    fs.writeFileSync(path.join(h.dir, "snap-2"), "第二次写入前\n", "utf8");
    let renders = 0;
    const view = { plugin: h.plugin, render: () => { renders += 1; } } as never;
    const list = fakeEl("div");
    renderChangeRows(view, list as never, [
      {
        call: { time: "2026-12-01T10:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md", pendingId: "pw-1" },
        missing: false,
        reviewed: true,
      },
      {
        call: { time: "2026-12-01T11:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md", pendingId: "pw-2" },
        missing: false,
        reviewed: true,
      },
    ] as never);
    const buttons = collectFake(list).filter((node) => node.tag === "button" && node.text === "回退");
    assert.equal(buttons.length, 2, "两行各自给出回退入口");
    await withConfirm(true, async () => {
      buttons[0].onclick?.();
      await flushMicro();
    });
    assert.equal(h.contents.get("notes/a.md"), "第一次写入前\n", "第一行回退到自己的写入前版本");
    await withConfirm(true, async () => {
      buttons[1].onclick?.();
      await flushMicro();
    });
    assert.equal(h.contents.get("notes/a.md"), "第二次写入前\n", "第二行回退到自己的写入前版本");
    assert.ok(renders > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("找不到该次快照时回退到路径最近一次快照，并在标题里说明", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-row-fallback-"));
  try {
    const h = makeAuditPlugin(tmp, {
      snapshots: [{ id: "snap-latest", path: "notes/a.md" }],
      files: { "notes/a.md": "当前内容\n" },
    });
    fs.writeFileSync(path.join(h.dir, "snap-latest"), "最近快照\n", "utf8");
    const view = { plugin: h.plugin, render: () => {} } as never;
    const list = fakeEl("div");
    renderChangeRows(view, list as never, [
      {
        call: { time: "2026-12-01T10:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md" },
        missing: false,
        reviewed: true,
      },
    ] as never);
    const revert = fakeButton(list, "回退");
    assert.ok(revert);
    assert.equal(revert.attrs.title, t("该路径最近一次快照"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("关闭「修改前存快照」时不再给出必然失败的回退按钮", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-row-off-"));
  try {
    const h = makeAuditPlugin(tmp, {
      snapshots: [{ id: "snap-1", path: "notes/a.md" }],
      enableAuditSnapshot: false,
      files: { "notes/a.md": "当前内容\n" },
    });
    fs.writeFileSync(path.join(h.dir, "snap-1"), "旧\n", "utf8");
    const view = { plugin: h.plugin, render: () => {} } as never;
    const list = fakeEl("div");
    renderChangeRows(view, list as never, [
      {
        call: { time: "2026-12-01T10:00:00.000Z", tool: "POST /note", agent: "a", path: "notes/a.md" },
        missing: false,
        reviewed: true,
      },
    ] as never);
    assert.equal(fakeButton(list, "回退"), undefined, "关闭快照后不得再给回退按钮");
    assert.ok(
      fakeTexts(list).some((text) => text.includes("已关闭修改前存快照，回退不可用")),
      "必须解释为什么没有回退"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("采纳成功提示直接带「回退」动作；无快照时明示无法回退", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-approve-"));
  try {
    const h = makeAuditPlugin(tmp, {
      snapshots: [{ id: "snap-1", path: "notes/a.md" }],
      decisions: [{ id: "d1", pendingId: "pw-1", decision: "approved", snapshotId: "snap-1", path: "notes/a.md" }],
      files: { "notes/a.md": "落盘后的新内容\n" },
    });
    fs.writeFileSync(path.join(h.dir, "snap-1"), "采纳前内容\n", "utf8");
    (h.plugin.agentApi as unknown as Record<string, unknown>).approvePendingWrite = async () => ({ path: "notes/a.md" });
    const view = { plugin: h.plugin, render: () => {} } as never;
    const fragments = (Notice as unknown as { fragments: unknown[] }).fragments;
    fragments.length = 0;
    await approvePendingWriteUi(view, "pw-1");
    assert.equal(fragments.length, 1, "采纳后必须给出带动作的提示");
    const fragment = fragments[0] as FakeEl;
    const revert = fakeButton(fragment, "回退");
    assert.ok(revert, "提示里必须直接带「回退」");
    revert.onclick?.();
    await flushMicro();
    await flushMicro();
    assert.equal(h.contents.get("notes/a.md"), "采纳前内容\n", "点击后回到采纳前内容");

    const noSnap = makeAuditPlugin(path.join(tmp, "b"), {
      snapshots: [],
      decisions: [{ id: "d2", pendingId: "pw-2", decision: "approved", path: "notes/b.md" }],
      files: { "notes/b.md": "新内容\n" },
    });
    (noSnap.plugin.agentApi as unknown as Record<string, unknown>).approvePendingWrite = async () => ({ path: "notes/b.md" });
    const view2 = { plugin: noSnap.plugin, render: () => {} } as never;
    fragments.length = 0;
    await approvePendingWriteUi(view2, "pw-2");
    const fragment2 = fragments[0] as FakeEl;
    assert.equal(fakeButton(fragment2, "回退"), undefined, "没有快照时不得给必然失败的按钮");
    assert.ok(fakeTexts(fragment2).some((text) => text.includes("本次未建快照，无法直接回退")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 第三批：统计与洞察口径（重建与实时同口径 / 页签不写回设置 / 明细跟随所选指标）──────────

type HeatMetric = (typeof METRICS)[number]["key"];

interface HeatEl extends FakeEl {
  hasClass(name: string): boolean;
  setCssStyles(styles: Record<string, string>): void;
}

/** 在既有 fakeEl 之上补齐 renderHeatmap 需要的 hasClass / setCssStyles，并让子节点同样具备（不改动已有桩）。 */
function heatmapEl(tag = "div"): HeatEl {
  const el = fakeEl(tag) as HeatEl;
  el.hasClass = (name: string) => el.classes.has(name);
  el.setCssStyles = () => {};
  el.createEl = (childTag: string, info?: unknown, cb?: (child: FakeEl) => void): FakeEl => {
    const child = heatmapEl(childTag);
    applyFakeInfo(child, info);
    el.children.push(child);
    cb?.(child);
    return child;
  };
  return el;
}

/** 只够跑 renderHeatmap 的假视图：记录重绘与保存次数，用于断言「切页签不写回设置」。 */
function heatmapHarness(metric: HeatMetric, selected: string | null, store: unknown) {
  const counters = { renders: 0, saves: 0 };
  const view = {
    metric: metric as HeatMetric,
    selected: selected as string | null,
    pendingFocusDate: null as string | null,
    plugin: {
      store,
      saveSettings: async () => {
        counters.saves += 1;
      },
    },
    render: () => {
      counters.renders += 1;
    },
    hideHeatTooltip: () => {},
    showHeatTooltip: () => {},
    moveHeatTooltip: () => {},
    // 用入参而非 view.metric，避免对象字面量自引用导致推断成 any。
    metricLabel: (): string => t(METRICS.find((item) => item.key === metric)?.label ?? metric),
  };
  return { view, counters };
}

test("热力图切指标只改视图内存态：不写回 settings.heatmapMetric、不触发保存", () => {
  const previous = getLocale();
  setLocale("zh");
  try {
    const store = {
      settings: settings({ heatmapMetric: "contribution" }),
      getDay: () => createEmptyDay(),
    };
    const { view, counters } = heatmapHarness("contribution", null, store);
    const root = heatmapEl("div");
    renderHeatmap(view as never, root as never);

    const tab = collectFake(root).find((node) => node.tag === "button" && node.text === t("专注分钟"));
    assert.ok(tab, "应渲染出指标页签");
    tab.onclick?.();
    assert.equal(view.metric, "focusMinutes", "页签选择必须生效");
    assert.equal(store.settings.heatmapMetric, "contribution", "设置里的默认指标不得被上次的选择覆盖");
    assert.equal(counters.saves, 0, "切页签不得触发保存");
    assert.equal(counters.renders, 1, "切换后重绘一次即可");
  } finally {
    setLocale(previous);
  }
});

test("日明细跟随所选指标：选中「专注分钟」时明细面板必须出现该项", () => {
  const previous = getLocale();
  setLocale("zh");
  try {
    const store = {
      settings: settings({ heatmapMetric: "contribution" }),
      getDay: (key: string) => (key === "2026-11-20" ? day({ focusMinutes: 25, contribution: 3 }) : createEmptyDay()),
    };
    const labelsOf = (root: FakeEl): string[] =>
      collectFake(root).filter((node) => node.classes.has("sd-detail-label")).map((node) => node.text);

    const plain = heatmapEl("div");
    renderHeatmap(heatmapHarness("contribution", "2026-11-20", store).view as never, plain as never);
    assert.ok(!labelsOf(plain).includes(t("专注分钟")), "未选中时明细不出现专注分钟（明细确实跟随指标）");

    const focusRoot = heatmapEl("div");
    renderHeatmap(heatmapHarness("focusMinutes", "2026-11-20", store).view as never, focusRoot as never);
    const labels = labelsOf(focusRoot);
    assert.ok(labels.includes(t("专注分钟")), `明细必须包含所选指标，实际：${labels.join(" / ")}`);
    const item = collectFake(focusRoot).find(
      (node) => node.classes.has("sd-day-item") && node.children.some((child) => child.text === t("专注分钟"))
    );
    assert.ok(item, "专注分钟必须占一行明细");
    assert.ok(
      item.children.some((child) => child.tag === "strong" && child.text === "25"),
      "专注分钟一行要带当日数值"
    );
  } finally {
    setLocale(previous);
  }
});

test("rebuildHistory：与实时统计同口径——单次写入套 wordsPerWriteCap，小时按文件 mtime 归档", async () => {
  const ctime = new Date("2026-11-01T10:00:00Z").getTime();
  // 与 ctime 相差 12.5 小时：任何时区下都落在不同小时，能验证归档用的是 mtime 而非 ctime。
  const mtime = new Date("2026-11-01T22:30:00Z").getTime();
  const body = "---\ncreated: 2026-11-01\n---\n" + "词".repeat(1000);
  const files = [{ path: "notes/a.md", parent: { path: "notes" }, stat: { ctime, mtime }, body }];
  const vault = {
    getMarkdownFiles: () => files.map((file) => ({ ...file })),
    cachedRead: async (file: { path: string }) => files.find((item) => item.path === file.path)?.body ?? "",
  };
  const days: Record<string, DayRecord> = {};
  const store = {
    settings: settings({ wordsPerWriteCap: 300 }),
    data: { days },
    updateDay: (key: string, cb: (record: DayRecord) => void) => {
      const record = days[key] ?? createEmptyDay();
      cb(record);
      days[key] = record;
    },
    recomputeContributions: () => {},
  };

  const result = await rebuildHistory(store as never, vault as never);
  const record = days["2026-11-01"];
  assert.ok(countWords(body) > 300, "构造的笔记必须超过封顶上限");
  assert.equal(record.wordsAdded, 300, "重建必须套用单次写入封顶，否则与实时统计对不上");
  assert.equal(record.capturedWords, capturedPortion(300), "捕获按封顶后的词数计算");
  assert.equal(record.hourlyWords[new Date(mtime).getHours()], 300, "小时归档用文件 mtime（事件时刻的近似）");
  assert.equal(record.hourlyWords[new Date(ctime).getHours()], 0, "不得再按 ctime 归档");
  assert.equal(record.folderWords["notes"], 300, "目录分布同样按封顶后的词数");
  assert.equal(result.words, 300);
  assert.equal(result.filledDays, 1);
});

test("rebuildHistory：已有部分数据的天只补空分布字段，不覆盖已有计数", async () => {
  const stamp = new Date("2026-11-05T10:00:00Z").getTime();
  const body = (key: string): string => `---\ncreated: ${key}\n---\n你好世界`;
  const files = [
    { path: "notes/existing.md", parent: { path: "notes" }, stat: { ctime: stamp, mtime: stamp }, body: body("2026-11-05") },
    { path: "notes/kept.md", parent: { path: "notes" }, stat: { ctime: stamp, mtime: stamp }, body: body("2026-11-06") },
  ];
  const vault = {
    getMarkdownFiles: () => files.map((file) => ({ ...file })),
    cachedRead: async (file: { path: string }) => files.find((item) => item.path === file.path)?.body ?? "",
  };
  const keptHourly = Array.from({ length: 24 }, (_, hour) => (hour === 3 ? 5 : 0));
  const days: Record<string, DayRecord> = {
    // 11-05：有计数但分布字段全空 → 只补分布。
    "2026-11-05": { ...createEmptyDay(), wordsAdded: 999, notesCreated: 9, edits: 3, tasksCompleted: 2, focusMinutes: 25 },
    // 11-06：分布字段已有数据 → 一个字节都不动。
    "2026-11-06": { ...createEmptyDay(), wordsAdded: 500, hourlyWords: keptHourly, folderWords: { old: 7 }, capturedWords: 7 },
  };
  const store = {
    settings: settings(),
    data: { days },
    updateDay: (key: string, cb: (record: DayRecord) => void) => {
      const record = days[key] ?? createEmptyDay();
      cb(record);
      days[key] = record;
    },
    recomputeContributions: () => {},
  };

  const result = await rebuildHistory(store as never, vault as never);
  const words = countWords(body("2026-11-05"));
  const hour = new Date(stamp).getHours();

  // 已有计数一个字都不能改。
  assert.equal(days["2026-11-05"].wordsAdded, 999, "已有新增词不得被覆盖");
  assert.equal(days["2026-11-05"].notesCreated, 9, "已有新建笔记数不得被覆盖");
  assert.equal(days["2026-11-05"].edits, 3, "编辑会话是过程数据，重建不得抹掉");
  assert.equal(days["2026-11-05"].tasksCompleted, 2);
  assert.equal(days["2026-11-05"].focusMinutes, 25);
  // 空着的分布字段要补上。
  assert.equal(days["2026-11-05"].hourlyWords[hour], words, "空的小时分布应补齐");
  assert.equal(days["2026-11-05"].folderWords["notes"], words, "空的目录分布应补齐");
  assert.equal(result.filledDays, 0, "没有任何一天是空白天，不写计数");
  assert.equal(result.backfilledDays, 1, "只有 11-05 需要补分布");

  // 分布已完整的天不得被重建结果改写。
  assert.deepEqual(days["2026-11-06"].hourlyWords, keptHourly, "已有分布不得被覆盖");
  assert.deepEqual(days["2026-11-06"].folderWords, { old: 7 }, "已有目录分布不得被覆盖");
  assert.equal(days["2026-11-06"].capturedWords, 7);
  assert.equal(days["2026-11-06"].wordsAdded, 500);
});

