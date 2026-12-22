// misc — 从 unit.test.ts 拆出，helpers 来自 ../helpers
import { test } from "node:test";
import assert from "node:assert/strict";
import { Notice, TFile, type Plugin } from "obsidian";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { contentHash } from "../../src/utils/hash";
import { configureAgent, configSnippet, isAgentConfigured, resolveBridgePath } from "../../src/agent/setup";
import * as setupNs from "../../src/agent/setup";
import { BRIDGE_SOURCE } from "../../src/agent/bridge-source";
import { diagnosticExport } from "../../src/ui/diagnostics-pure";
import {
  computeContribution,
  createEmptyDay,
  DEFAULT_SETTINGS,
  type AgentUsageMap,
  type DayRecord,
  type FocusSessionRecord,
  type MemoRecord,
  type PendingWriteRecord,
  type PersistedPomodoro,
  type SedimentSettings,
  type DiagnosticRecord,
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
import { countWords, countCheckedTasks, noteDateKey, capturedPortion, Tracker } from "../../src/tracker";
import { PomodoroManager, type PomodoroStorage } from "../../src/features/pomodoro";
import { MemoManager } from "../../src/features/memo";
import { buildWeeklyReview } from "../../src/features/review";
import SedimentPlugin from "../../src/main";
import { normalizeFolder } from "../../src/utils/vault";
import { TaskManager } from "../../src/features/tasks";
import { buildStatsCsv, buildExportJson, DEFAULT_EXPORT_OPTIONS } from "../../src/features/export";
import { todayLine, parseEmbedOptions, heatmapSvg } from "../../src/features/embed";
import { rebuildHistory } from "../../src/features/rebuild";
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
import { FileBridge, writeAtomic } from "../../src/features/file-bridge";
import type { BridgeAdapter } from "../../src/features/file-bridge";
import { reconcilePendingWrites, markStaleByPaths } from "../../src/agent/reconcile";
import { SemanticIndex, tokenizeSemanticText } from "../../src/agent/semantic";
import { AgentServer, sanitizeServerError, tokensMatch } from "../../src/agent/server";
import { idempotencyKey, redactAuditPath, redactSecrets } from "../../src/agent/security";
import { computeDiff } from "../../src/ui/diff-modal";
import { barChart, escapeAttr, goalRing, mean, multiLine, referenceLines, ring, sparkline } from "../../src/utils/charts";
import { aggregateStrata, listMonths, recentStrataRange } from "../../src/utils/strata";
import { logError } from "../../src/utils/log-error";
import { getLocale, localeFromPersisted, setLocale, t, tf } from "../../src/i18n";
import { findViolations, stripComments } from "../../scripts/lint-i18n.mjs";
import { finalizeChangelog } from "../../scripts/release-changelog.mjs";
import { parseJsonLines } from "../../scripts/jsonl.mjs";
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
  pendingReviewChanges,
  reviewBadgeCount,
} from "../../src/views/dashboard/review-queue";
import { SETTINGS_SECTIONS, settingsSection } from "../../src/ui/settings-sections";
import {
  OllamaEmbeddingClient,
  cosineSimilarity,
  hashText,
  normalizeEndpoint,
  type RequestFn,
} from "../../src/agent/embedding";
import { renderYearly } from "../../src/views/dashboard/sections/insights";
import { scanKnowledgeState, type KnowledgeFile } from "../../src/features/knowledge-state";
import { delegateHealthIssues, HEALTH_LABEL, scanNoteHealth } from "../../src/features/health";
import {
  LEGACY_FOLDER_MIGRATIONS,
  migrateLegacyFolders,
  planFolderMigrations,
  planFolderUndo,
  undoFolderMigration,
} from "../../src/features/folder-migration";
import {
  folderEquals,
  syncDailyNotesFolder,
  createDailyNotesAccess,
  type DailyNotesFolderAccess,
} from "../../src/features/daily-notes-sync";
import {
  bridgePendingId,
  bridgeProposalIdFromPath,
  bridgeTextTooLarge,
  buildBridgeDecision,
  isBridgeProposalId,
  parseBridgeProposal,
} from "../../src/agent/bridge-schema";
import { TFileWithPath, day, settings, accessSettings, fakeStore, LayoutFn, layoutFn, fakeSetupPlugin, openCodeTarget, fakeVault, fakePluginWith, fakeAgentPlugin, TFileStub, asApiError, HoldResult, memoryVault, fakeConfirmPlugin, pendingIdOf, newTFile, noticeMessages, fakeClock, trackerHarness, pomodoroHarness, memoryStorage, memoHarness, rawHttp, seedAgentMemo, pendingRecord, fakeHealthPlugin, fakeSemanticPlugin, fakeEmbed, migrationHarness, fakeBridgeHarness, proposalPath, decisionPath } from "../helpers";
test("C2：embed.todayLine 中英文走 tf()，EN 不再泄漏中文", async () => {
  const { vault } = fakeVault();
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();
  const key = dateKey(new Date());
  store.data.days[key] = day({ contribution: 12, wordsAdded: 340, notesCreated: 2 });
  store.data.memos = [{ date: key } as unknown as MemoRecord];
  const prev = getLocale();
  try {
    setLocale("zh");
    assert.equal(todayLine(store), "贡献 12 分 · 新增 340 字 · 新建 2 篇 · 速记 1 条");
    setLocale("en");
    assert.equal(todayLine(store), "Contrib 12 pts · 340 words added · 2 notes created · 1 memos");
  } finally {
    setLocale(prev);
  }
});

test("C3：EN 月份模板 {year}-{month} 配合补零月份输出 ISO 年月", () => {
  const prev = getLocale();
  try {
    setLocale("en");
    // 海报标题调用方现在传补零月份字符串，EN 渲染为 2026-01 而非 2026-1。
    assert.equal(tf("{year} 年 {month} 月", { year: 2026, month: "01" }), "2026-01");
    assert.equal(tf("{year} 年 {month} 月", { year: 2026, month: "12" }), "2026-12");
    setLocale("zh");
    assert.equal(tf("{year} 年 {month} 月", { year: 2026, month: "01" }), "2026 年 01 月");
  } finally {
    setLocale(prev);
  }
});

test("终审 1：claimAgentTask/completeAgentTask 日记路径过 patch 门禁；人用 bypass 面不受影响", async () => {
  // 黑名单含日记目录：Agent claim/complete 都 403，零落盘（标签不动、syncTags 不触达）。
  const denied = fakeConfirmPlugin({ agentWorkMode: "auto", deniedFolders: DEFAULT_SETTINGS.dailyNoteFolder });
  let syncCalls = 0;
  denied.plugin.memos.syncTags = async () => { syncCalls += 1; };
  const memo = seedAgentMemo(denied);
  await assert.rejects(denied.api.claimAgentTask("m1"), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403 && /daily/.test(e.message);
  });
  await assert.rejects(denied.api.completeAgentTask("m1"), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403;
  });
  assert.equal(syncCalls, 0, "被拒时不得触达 memos.syncTags");
  assert.deepEqual(memo.tags, ["to-agent"], "被拒时不得改标签");
  assert.equal(memo.converted, false, "被拒时不得标记完成");
  assert.equal(denied.files.size, 0, "零落盘");

  // readonly 档：patch 操作被拒（403 OPERATION_DENIED）。
  const ro = fakeConfirmPlugin({
    agentWorkMode: "readonly",
    agentAllowRead: true, agentAllowCreate: false, agentAllowPatch: false, agentAllowOverwrite: false,
  });
  seedAgentMemo(ro);
  await assert.rejects(ro.api.claimAgentTask("m1"), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && e.status === 403 && /readonly 模式拒绝写入/.test(e.message);
  });
  await assert.rejects(ro.api.completeAgentTask("m1"), (error) => asApiError(error).code === "OPERATION_DENIED");

  // allowlist 不含日记目录：fail-closed，同样 403。
  const allowlist = fakeConfirmPlugin({ agentWorkMode: "auto", agentAccessMode: "allowlist", agentAllowedFolders: "知识" });
  seedAgentMemo(allowlist);
  await assert.rejects(allowlist.api.claimAgentTask("m1"), (error) => asApiError(error).code === "FORBIDDEN");

  // 人用看板调用面（bypassAccess=true）：readonly + 黑名单下照常认领/完成。
  const human = fakeConfirmPlugin({
    agentWorkMode: "readonly", deniedFolders: DEFAULT_SETTINGS.dailyNoteFolder,
    agentAllowRead: true, agentAllowCreate: false, agentAllowPatch: false, agentAllowOverwrite: false,
  });
  let humanSync = 0;
  human.plugin.memos.syncTags = async () => { humanSync += 1; };
  seedAgentMemo(human);
  const claimed = (await human.api.claimAgentTask("m1", true)) as MemoRecord;
  assert.deepEqual(claimed.tags, ["agent-in-progress"]);
  const done = (await human.api.completeAgentTask("m1", "知识/产出.md", true)) as MemoRecord;
  assert.deepEqual((done as MemoRecord).tags, ["agent-done"]);
  assert.equal(done.converted, true);
  assert.equal(done.resultPath, "知识/产出.md");
  assert.equal(humanSync, 2, "人用面两次操作都正常同步日记标签");
});

test("completeAgentTask：resultPath 越界写法被拒，合法路径归一化后记录", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  seedAgentMemo(ctx);
  await assert.rejects(ctx.api.completeAgentTask("m1", "../../etc/passwd.md", true), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN";
  });
  await assert.rejects(
    ctx.api.completeAgentTask("m1", ".obsidian/x.md", true),
    (error) => asApiError(error).code === "FORBIDDEN"
  );
  const done = (await ctx.api.completeAgentTask("m1", "/知识/产出.md", true)) as MemoRecord;
  assert.equal(done.resultPath, "知识/产出.md", "前导斜杠归一化后记录");
});

test("completeAgentTask：非 .md 结果引用可完成，越界写法仍被拒", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  seedAgentMemo(ctx);
  const done = (await ctx.api.completeAgentTask("m1", "reports/结果.json", true)) as MemoRecord;
  assert.equal(done.resultPath, "reports/结果.json", "结果引用不应被强制改成 .md");
  assert.ok(done.tags.includes("agent-done"));
  assert.equal(done.converted, true);

  const denied = fakeConfirmPlugin({ agentWorkMode: "auto" });
  seedAgentMemo(denied);
  await assert.rejects(denied.api.completeAgentTask("m1", "../out.json", true), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN";
  });
  await assert.rejects(denied.api.completeAgentTask("m1", ".obsidian/out.json", true), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN";
  });
});

test("发版准备：缺少 [Unreleased] 时显式失败，不再自动生成空版本段", () => {
  assert.throws(
    () => finalizeChangelog("# 更新记录\n\n## [1.2.0] - 2026-01-01\n\n- 条目\n", "1.3.0"),
    /Unreleased/,
    "缺 [Unreleased] 应报错，而不是插空段后交给 verifier 拦下"
  );

  const result = finalizeChangelog("# 更新记录\n\n## [Unreleased]\n\n- 条目\n", "1.3.0", "2026-12-08");
  assert.equal(result.changed, true);
  assert.match(result.changelog, /## \[1\.3\.0\] - 2026-12-08/);
  assert.doesNotMatch(result.changelog, /Unreleased/);

  const again = finalizeChangelog(result.changelog, "1.3.0", "2026-12-09");
  assert.equal(again.changed, false, "已定稿的版本重复执行应保持幂等");
});

test("claim/completeAgentTask：不存在或非任务速记返回带状态码的 ApiError", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  await assert.rejects(ctx.api.claimAgentTask("missing"), (error) => {
    const e = asApiError(error);
    return e.code === "NOT_FOUND" && e.status === 404;
  });
  ctx.store.data.memos.push({
    id: "plain", date: dateKey(new Date()), time: "00:00", text: "普通速记", tags: [], converted: false,
  });
  await assert.rejects(ctx.api.claimAgentTask("plain"), (error) => {
    const e = asApiError(error);
    return e.code === "INVALID_INPUT" && e.status === 400;
  });
  await assert.rejects(ctx.api.completeAgentTask("missing"), (error) => {
    const e = asApiError(error);
    return e.code === "NOT_FOUND" && e.status === 404;
  });
});

test("终审 2：recordWorkLog 目标已存在按 patch 过门禁——draft 档第二次被拒且不改动既有日志", async () => {
  const draftFlags = { agentAllowRead: true, agentAllowCreate: true, agentAllowPatch: false, agentAllowOverwrite: false };
  const ctx = fakeConfirmPlugin({ agentWorkMode: "draft", ...draftFlags });
  const first = (await ctx.api.recordWorkLog({ task: "t1", summary: "第一条" })) as HoldResult;
  assert.equal(first.pending, undefined, "draft 档首条直接新建落盘");
  const logPath = `Sediment/agent-logs/${dateKey(new Date())}.md`;
  const content = ctx.files.get(logPath);
  assert.ok(content?.includes("第一条"));

  await assert.rejects(ctx.api.recordWorkLog({ task: "t2", summary: "第二条" }), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && e.status === 403;
  });
  assert.equal(ctx.files.get(logPath), content, "被拒的追加不得改动既有日志");
  assert.equal(ctx.store.data.workLogs.length, 1, "被拒条目不得入库");

  // confirm 档同步：首条挂起（create 门禁），采纳落盘后第二条按 patch 门禁被拒、不转挂起。
  const confirm = fakeConfirmPlugin({ agentWorkMode: "confirm", ...draftFlags });
  const held = (await confirm.api.recordWorkLog({ task: "t1", summary: "s" })) as HoldResult;
  await confirm.api.approvePendingWrite(pendingIdOf(held));
  assert.ok(confirm.files.has(logPath), "采纳后日志已落盘");
  await assert.rejects(confirm.api.recordWorkLog({ task: "t2", summary: "s2" }), (error) => asApiError(error).code === "OPERATION_DENIED");
  assert.equal(confirm.pendingWrites.length, 0, "门禁先于挂起：被拒的第二条不产生待审项");
});

test("终审 3：snapshotTasks 日记缺失按 create 过门禁——patch=true/create=false 不得凭空建日记", async () => {
  const files = { "Sediment/daily/2020-01-01.md": "- [ ] 遗留任务\n" };
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", agentAllowCreate: false, agentAllowPatch: true }, files);
  const dailyPath = dailyNotePath(ctx.store.settings, new Date());
  await assert.rejects(ctx.api.snapshotTasks(), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && e.status === 403;
  });
  assert.equal(ctx.files.has(dailyPath), false, "被拒时不得新建日记");

  // confirm 档同样：门禁先于挂起，不产生待审项。
  const confirm = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowCreate: false, agentAllowPatch: true }, files);
  await assert.rejects(confirm.api.snapshotTasks(), (error) => asApiError(error).code === "OPERATION_DENIED");
  assert.equal(confirm.pendingWrites.length, 0);

  // 日记已存在：按 patch 过门禁，create=false 不影响追加。
  const existing = fakeConfirmPlugin(
    { agentWorkMode: "auto", agentAllowCreate: false, agentAllowPatch: true },
    { ...files, [dailyPath]: "# 今天\n" }
  );
  const res = (await existing.api.snapshotTasks()) as HoldResult & { count: number };
  assert.equal(res.count, 1);
  assert.ok(String(existing.files.get(dailyPath)).includes("遗留任务"));

  // create 允许时缺日记照常新建（不破坏既有行为）。
  const ok = fakeConfirmPlugin({ agentWorkMode: "auto" }, files);
  const okRes = (await ok.api.snapshotTasks()) as HoldResult & { count: number };
  assert.equal(okRes.count, 1);
  assert.ok(ok.files.has(dailyNotePath(ok.store.settings, new Date())));
});

test("终审 4：年轮图月份标签走 tf()（EN 无中文泄漏），SVG 带 role=img 与 aria-label", () => {
  const year = new Date().getFullYear();
  const days: Record<string, DayRecord> = { [`${year}-01-05`]: day({ contribution: 4 }) };
  const html: string[] = [];
  class FakeSvg {
    readonly tagName = "svg";
    constructor(readonly raw: string) {}
  }
  const globals = globalThis as unknown as { DOMParser: unknown };
  const previousParser = globals.DOMParser;
  globals.DOMParser = class {
    parseFromString(svg: string) {
      return { body: { firstElementChild: new FakeSvg(svg) } };
    }
  };
  const slot = {
    ownerDocument: { importNode: (node: unknown) => node },
    appendChild: (node: FakeSvg) => { html.push(node.raw); },
    replaceChildren: () => {},
    setAttribute: () => {},
    querySelector: () => undefined,
    createDiv: () => ({}),
  };
  const card = { setAttribute: () => {}, querySelector: () => undefined, createDiv: () => slot };
  const view = {
    insightsSection: "wheel",
    analyticsCard: () => card,
    render: () => {},
    plugin: { store: { settings: { showMoonPhase: true }, data: { days }, getDay: (key: string) => days[key] ?? createEmptyDay() } },
  };
  const prev = getLocale();
  try {
    setLocale("zh");
    renderYearly(view as never, {} as never);
    const zh = html[0];
    assert.ok(zh.includes(">1月<") && zh.includes(">12月<"), "ZH 月份标签保持 {n}月 口径");
    assert.match(zh, /role="img"/, "年轮 SVG 必须带 role=img");
    assert.match(zh, /aria-label="[^"]*年轮/, "aria-label 复用指纹图同款转义口径");
    setLocale("en");
    renderYearly(view as never, {} as never);
    const en = html[1];
    assert.ok(!/[\u4e00-\u9fff]/.test(en), "EN 年轮不得泄漏中文");
    assert.match(en, /aria-label="[^"]*Year wheel/);
    assert.ok(en.includes(">1<") && en.includes(">12<"), "EN 月份标签输出数字");
  } finally {
    setLocale(prev);
    globals.DOMParser = previousParser;
  }
});

test("styles.css 审核行可读性回归：mod-cta 对比度与信息列宽", () => {
  const css = fs.readFileSync("styles.css", "utf8");
  // 根因 1：.sd-audit-actions button 只改背景不改颜色，mod-cta 的白字落在浅色背景上（实测 1.1:1）。
  const cta = /\.sd-audit-actions button\.mod-cta\s*\{[^}]*\}/.exec(css);
  assert.ok(cta, "缺少 .sd-audit-actions button.mod-cta 覆盖规则");
  assert.match(cta[0], /color:\s*var\(--text-on-accent\)/, "mod-cta 必须显式声明字色");
  assert.match(cta[0], /background:\s*var\(--interactive-accent\)/, "mod-cta 必须恢复强调背景，不能继承 secondary 浅底");
  // 根因 2：审核行整条信息塞进 112px 元信息列 + faint 10px，路径被截断且对比度 2.85:1。
  const audit = /\.sd-feed-row-audit\s*\{[^}]*\}/.exec(css);
  assert.ok(audit, "缺少审核行独立布局 .sd-feed-row-audit");
  assert.match(audit[0], /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto/, "信息列须占剩余宽度，不复用 112px 元信息列");
  const span = /\.sd-feed-row-audit\s*>\s*span\s*\{[^}]*\}/.exec(css);
  assert.ok(span, "缺少审核行信息 span 规则");
  assert.match(span[0], /color:\s*var\(--text-muted\)/, "审核行信息须用可读的 muted 色");
  assert.match(span[0], /font-size:\s*11px/, "审核行信息字号不得低于 11px");
});

test("styles.css 视觉收口：页签 deep 配色与 caption 字号下限", () => {
  const css = fs.readFileSync("styles.css", "utf8");
  assert.equal(
    (css.match(/font-size:\s*(?:9|10)(?:\.5)?px/g) ?? []).length,
    0,
    "9/10px 必须统一走 --sediment-caption-size"
  );
  const active = /\.sd-tab\.is-active,\s*\.sd-range\.is-active,\s*\.sd-metric-tab\.is-active\s*\{[^}]*\}/.exec(css);
  assert.ok(active, "缺少 active 页签/档位规则");
  assert.match(active[0], /color:\s*var\(--text-normal\)/, "active 页签须用主题正文色，不再用白字压中亮主色");
  assert.match(active[0], /background:\s*var\(--sd-accent-soft/, "active 页签须用低饱和主色底");
  const primary = /\.sd-today-action\.is-primary\s*\{[^}]*\}/.exec(css);
  assert.ok(primary, "缺少主操作按钮规则");
  assert.match(primary[0], /background:\s*var\(--sd-accent-strong/, "主按钮须用加深主色");
  assert.match(primary[0], /color:\s*#fff/, "主按钮白字须落在加深主色上");
  const cta = /\.sd-dashboard button\.mod-cta\s*\{[^}]*\}/.exec(css);
  assert.ok(cta, "缺少看板 mod-cta 统一规则");
  assert.match(cta[0], /background:\s*var\(--sd-accent-strong/, "看板内 mod-cta 须用加深主色");
  assert.match(cta[0], /color:\s*#fff/, "看板内 mod-cta 须用白字压加深主色");
  for (const tab of ["today", "insights", "agent"]) {
    const block = new RegExp(`\\.sd-dashboard\\[data-tab="${tab}"\\]\\s*\\{[^}]*\\}`).exec(css);
    assert.ok(block, `缺少 ${tab} 页签主色块`);
    assert.match(block[0], /--sd-accent-strong:\s*color-mix/, `${tab} 缺少加深主色`);
    assert.match(block[0], /--sd-accent-soft:\s*color-mix/, `${tab} 缺少主色柔底`);
  }
});

test("上架准备：manifest 描述为英文且桌面专用，README 有英文概述，本地提交清单格式正确", () => {
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8")) as {
    description: string;
    isDesktopOnly: boolean;
  };
  assert.equal(/[\u4e00-\u9fff]/.test(manifest.description), false);
  assert.match(manifest.description, /Local-first/i);
  assert.equal(manifest.isDesktopOnly, true, "使用 Node API 须标记桌面专用");
  const readme = fs.readFileSync("README.md", "utf8");
  assert.match(readme, /local, controllable AI write auditing/i);
  // 社区目录以英文为主：主 README 不得混入中文字面量，中文完整文档在 README.zh-CN.md。
  assert.equal(/[\u4e00-\u9fff]/.test(readme), false, "README.md 应保持纯英文");
  const readmeZh = fs.readFileSync("README.zh-CN.md", "utf8");
  assert.match(readmeZh, /README\.md/);
  // 提交清单本地维护、不入库（docs/ 已忽略）：CI 无此文件时跳过，不能因此判失败。
  const checklistPath = "docs/marketplace-submission.md";
  if (fs.existsSync(checklistPath)) {
    const checklist = fs.readFileSync(checklistPath, "utf8");
    assert.match(checklist, /community\.obsidian\.md/);
    assert.match(checklist, /不带 `v` 前缀/);
    assert.match(checklist, /main\.js/);
  }
});

test("reconcile：before 非空且目标不存在 → stale；新建类不受影响；幂等", () => {
  const records = [
    pendingRecord(),
    pendingRecord({ id: "pw-2", before: "", path: "notes/new.md", tool: "write_note" }),
    pendingRecord({ id: "pw-3", path: "notes/b.md" }),
  ];
  const marked = reconcilePendingWrites(records, (p) => p === "notes/b.md");
  assert.equal(marked, 1);
  assert.equal(records[0].stale, true);
  assert.equal(records[1].stale, undefined, "新建类（before 为空）不标记");
  assert.equal(records[2].stale, undefined);
  assert.equal(reconcilePendingWrites(records, (p) => p === "notes/b.md"), 0, "已标记的不重复计数");
});

test("markStaleByPaths：删除/重命名路径命中即标记", () => {
  const records = [pendingRecord(), pendingRecord({ id: "pw-2", path: "notes/b.md" })];
  assert.equal(markStaleByPaths(records, ["notes/a.md"]), 1);
  assert.equal(records[0].stale, true);
  assert.equal(records[1].stale, undefined);
  assert.equal(markStaleByPaths(records, ["notes/a.md"]), 0, "已 stale 不重复");
});

test("store：reconcilePending / markPendingWritesStale 有标记才落盘", () => {
  const store = Object.create(Store.prototype) as Store;
  let saves = 0;
  (store as any).data = { pendingWrites: [pendingRecord()] };
  (store as any).scheduleSave = () => {
    saves += 1;
  };
  assert.equal(store.reconcilePending(() => false), 1);
  assert.equal(saves, 1);
  assert.equal(store.markPendingWritesStale(["notes/a.md"]), 0, "已 stale 不再计数也不落盘");
  assert.equal(saves, 1);
  (store as any).data.pendingWrites = [pendingRecord({ id: "pw-2" })];
  assert.equal(store.markPendingWritesStale(["notes/a.md"]), 1, "未标记项命中即计入");
  assert.equal(saves, 2, "有标记时落盘");
});

test("confirm 档：目标被删除后采纳报 STALE_PENDING，失效项保留待驳回", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "line1\n" });
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "X" })) as HoldResult;
  const id = pendingIdOf(held);
  ctx.files.delete("notes/a.md");
  await assert.rejects(ctx.api.approvePendingWrite(id), (error) => asApiError(error).code === "STALE_PENDING");
  assert.equal(ctx.pendingWrites.length, 1, "失效项保留，等用户驳回");
  ctx.api.rejectPendingWrite(id);
  assert.equal(ctx.pendingWrites.length, 0);
});

test("confirm 档：已标记 stale 的待审项直接拒绝采纳", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "line1\n" });
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "X" })) as HoldResult;
  const id = pendingIdOf(held);
  ctx.pendingWrites[0].stale = true;
  await assert.rejects(ctx.api.approvePendingWrite(id), (error) => asApiError(error).code === "STALE_PENDING");
  assert.equal(ctx.files.get("notes/a.md"), "line1\n", "未落盘");
});

test("i18n：stale 相关英文条目已收录", () => {
  setLocale("en");
  try {
    assert.equal(t("目标已删除/移动"), "Target deleted/moved");
    assert.equal(t("失效项（目标被删除/移动）只能驳回，让 Agent 重发。"), "Stale items (target deleted/moved) can only be rejected; ask the agent to resend.");
  } finally {
    setLocale("zh");
  }
});

test("scanKnowledgeState：只统计知识目录，来源缺失记未登记（不定罪）", () => {
  const files: KnowledgeFile[] = [
    { path: "knowledge/技术/a.md", mtime: Date.UTC(2026, 10, 20), frontmatter: { sediment_status: "draft", source: "agent" } },
    { path: "knowledge/技术/b.md", mtime: Date.UTC(2026, 10, 21), frontmatter: { sediment_status: "accepted", source: "human" } },
    { path: "knowledge/项目/c.md", mtime: Date.UTC(2026, 10, 19), frontmatter: {} },
    { path: "knowledge/root.md", mtime: Date.UTC(2026, 10, 18), frontmatter: { category: "方法" } },
    { path: "notes/outside.md", mtime: Date.now(), frontmatter: {} },
  ];
  const state = scanKnowledgeState(files, "knowledge");
  assert.equal(state.total, 4);
  assert.equal(state.drafts, 1);
  assert.equal(state.accepted, 1);
  assert.equal(state.unstatused, 2, "既非 draft 也非 accepted 的笔记计入未标状态");
  assert.equal(state.agentSourced, 1);
  assert.equal(state.humanSourced, 1);
  assert.equal(state.unregistered, 2);
  assert.deepEqual(state.unregisteredPaths.sort(), ["knowledge/root.md", "knowledge/项目/c.md"]);
  assert.deepEqual(state.categories, [
    { name: "技术", count: 2 },
    { name: "方法", count: 1 },
    { name: "项目", count: 1 },
  ]);
  assert.equal(state.lastUpdated, dateKey(new Date(Date.UTC(2026, 10, 21))));
});

test("scanKnowledgeState：自定义 source 值视为已登记，不诱导覆盖", () => {
  const files: KnowledgeFile[] = [
    { path: "knowledge/工程实践/a.md", mtime: 0, frontmatter: { source: "ta/周报.md; ta/TA_Harness_说明.md" } },
    { path: "knowledge/工程实践/b.md", mtime: 0, frontmatter: { source: "   " } },
    { path: "knowledge/工程实践/c.md", mtime: 0, frontmatter: { source: "human" } },
  ];
  const state = scanKnowledgeState(files, "knowledge");
  assert.equal(state.unregistered, 1, "只有 source 缺失/空白才算未登记");
  assert.deepEqual(state.unregisteredPaths, ["knowledge/工程实践/b.md"]);
  assert.equal(state.humanSourced, 1);
  assert.equal(state.agentSourced, 0);
});

test("scanKnowledgeState：空库返回零值；未登记列表封顶 20", () => {
  const empty = scanKnowledgeState([], "knowledge");
  assert.equal(empty.total, 0);
  assert.equal(empty.unstatused, 0);
  assert.equal(empty.lastUpdated, null);
  const many: KnowledgeFile[] = Array.from({ length: 25 }, (_, i) => ({
    path: `knowledge/x/f${i}.md`,
    mtime: 0,
    frontmatter: {},
  }));
  const state = scanKnowledgeState(many, "knowledge");
  assert.equal(state.unregistered, 25);
  assert.equal(state.unregisteredPaths.length, 20);
});

test("i18n：知识库现状卡英文条目已收录", () => {
  setLocale("en");
  try {
    assert.equal(t("知识库现状"), "Knowledge base");
    assert.equal(t("来源未登记"), "Unregistered source");
  } finally {
    setLocale("zh");
  }
});

test("i18n：来源未登记卡英文条目已收录", () => {
  setLocale("en");
  try {
    assert.equal(t("标记为人工"), "Mark as human");
    assert.equal(t("已标记为人工来源"), "Marked as human source");
  } finally {
    setLocale("zh");
  }
});

test("健康度六项：草稿滞留 / 疑似重复 / 空壳；排序与上限不变", () => {
  const old = Date.now() - 30 * 86400000;
  const plugin = fakeHealthPlugin(
    [
      { path: "knowledge/技术/草稿.md", mtime: old, frontmatter: { sediment_status: "draft" } },
      { path: "a/同名.md", size: 100 },
      { path: "b/同名.md", size: 100 },
      { path: "c/空.md", size: 4 },
    ],
    {},
    { knowledgeFolder: "knowledge" }
  );
  const issues = scanNoteHealth(plugin);
  const kinds = issues.map((issue) => issue.kind);
  assert.ok(kinds.includes("draft-stale"));
  assert.ok(kinds.includes("duplicate-title"));
  assert.ok(kinds.includes("empty-note"));
  const order = { "broken-link": 0, "draft-stale": 1, "duplicate-title": 2, orphan: 3, "empty-note": 4, stale: 5 } as Record<string, number>;
  const sorted = [...issues].sort((a, b) => order[a.kind] - order[b.kind]);
  assert.deepEqual(issues.map((issue) => issue.kind), sorted.map((issue) => issue.kind));
  const draft = issues.find((issue) => issue.kind === "draft-stale");
  assert.match(draft?.detail ?? "", /30 天/);
  assert.equal(issues.filter((issue) => issue.kind === "duplicate-title").length, 2);
});

test("健康度：孤儿 / 断链 / 久未更新三类被识别（F13）", () => {
  const old = Date.now() - 120 * 86400000;
  const plugin = fakeHealthPlugin(
    [
      { path: "orphan.md", size: 100 },
      { path: "broken.md", size: 100 },
      { path: "stale.md", mtime: old, size: 100 },
    ],
    {
      resolved: { "stale.md": { "target.md": 1 } },
      unresolved: { "broken.md": { a: 1, b: 1, c: 1, d: 1 } },
    },
    { knowledgeFolder: "knowledge" }
  );
  const issues = scanNoteHealth(plugin);
  assert.ok(issues.some((i) => i.kind === "orphan" && i.path === "orphan.md"));
  const broken = issues.find((i) => i.kind === "broken-link" && i.path === "broken.md");
  assert.ok(broken);
  assert.match(broken!.detail, /等 4 处/, "超过 3 条断链要截断显示");
  const stale = issues.find((i) => i.kind === "stale" && i.path === "stale.md");
  assert.ok(stale);
  assert.match(stale!.detail, /120 天/);
});

test("健康度：知识目录外的 draft 不触发草稿滞留", () => {
  const old = Date.now() - 30 * 86400000;
  const plugin = fakeHealthPlugin(
    [{ path: "notes/draft.md", mtime: old, frontmatter: { sediment_status: "draft" } }],
    {},
    { knowledgeFolder: "knowledge" }
  );
  const issues = scanNoteHealth(plugin);
  assert.equal(issues.some((issue) => issue.kind === "draft-stale"), false);
});

test("EN locale：addKnowledge 生成的知识笔记零 CJK", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", knowledgeFolder: "knowledge" });
  setLocale("en");
  try {
    const result = await ctx.api.addKnowledge({
      title: "Local search",
      content: "TF-IDF baseline with optional embeddings.",
      tags: ["search"],
      category: "tech",
    });
    const doc = ctx.files.get(result.path) ?? "";
    assert.equal(/[\u4e00-\u9fff]/.test(doc), false, doc);
    assert.match(doc, /Summary/);
  } finally {
    setLocale("zh");
  }
});

test("EN locale：recordWorkLog 生成的工作日志零 CJK", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  setLocale("en");
  try {
    await ctx.api.recordWorkLog({
      agent: "qoder",
      task: "Ship stale guard",
      summary: "Added STALE_PENDING rejection.",
    });
    // R4：workLogFolder 默认 Sediment/agent-logs，路径不是库根。
    const doc = ctx.files.get(`Sediment/agent-logs/${dateKey(new Date())}.md`) ?? "";
    assert.equal(/[\u4e00-\u9fff]/.test(doc), false, doc);
  } finally {
    setLocale("zh");
  }
});

test("EN locale：健康任务文本零 CJK", async () => {
  const ctx = fakeConfirmPlugin({});
  setLocale("en");
  try {
    await delegateHealthIssues(ctx.plugin as never, [
      { kind: "orphan", path: "notes/a.md", detail: "no links" },
    ]);
    const memo = ctx.plugin.store.data.memos[0];
    assert.ok(memo, "须创建任务速记");
    assert.equal(/[\u4e00-\u9fff]/.test(memo.text), false, memo.text);
    assert.ok(memo.text.includes(t(HEALTH_LABEL.orphan)), memo.text);
  } finally {
    setLocale("zh");
  }
});

test("EN locale：searchNotes 的速记/工作日志/草稿标题零 CJK", async () => {
  // 草稿分支靠 basename 命中 + frontmatter.sediment_status，正文不含 needle，
  // 因此三条结果分别来自 memo / worklog / draft 三个分支。
  const ctx = fakeConfirmPlugin({}, { "knowledge/english-draft.md": "Awaiting review.\n" });
  ctx.plugin.app.metadataCache.getFileCache = (file: { path: string }) =>
    file.path === "knowledge/english-draft.md" ? { frontmatter: { sediment_status: "draft" } } : undefined;
  ctx.plugin.store.data.memos.push({
    id: "m1", date: "2026-11-21", time: "10:00", text: "english note", tags: [], converted: false,
  });
  ctx.plugin.store.data.workLogs.push({
    id: "w1", date: "2026-11-21", time: "11:00", agent: "qoder",
    task: "english task", summary: "english summary", decisions: "", files: [],
    learnings: "", openQuestions: "", tags: [],
  });
  setLocale("en");
  try {
    const hits = await ctx.api.searchNotes("english");
    assert.equal(hits.length, 3, JSON.stringify(hits));
    for (const hit of hits) {
      assert.equal(/[\u4e00-\u9fff]/.test(hit.title), false, hit.title);
    }
    assert.equal(hits.find((hit) => hit.kind === "memo")?.title, "Memo 2026-11-21 10:00");
    assert.equal(hits.find((hit) => hit.kind === "worklog")?.title, "Work log 2026-11-21 11:00 · qoder");
    const draft = hits.find((hit) => hit.kind === "draft");
    assert.ok(draft, "须命中草稿标题");
    assert.equal(draft.title, "english-draft");
    assert.equal(draft.snippet, "Knowledge draft pending review");
  } finally {
    setLocale("zh");
  }
  const zhHits = await ctx.api.searchNotes("english");
  assert.equal(zhHits.find((hit) => hit.kind === "memo")?.title, "速记 2026-11-21 10:00");
});

test("embedding：Ollama 客户端形状校验与错误路径", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const client = new OllamaEmbeddingClient("http://127.0.0.1:11434/", "bge-m3", async (options) => {
    calls.push({ url: options.url, body: options.body ?? "" });
    const body = JSON.parse(options.body ?? "{}") as { input: string[] };
    return { status: 200, json: { embeddings: body.input.map(() => [0.1, 0.2, 0.3]) } };
  });
  const vectors = await client.embed(["a", "b"]);
  assert.equal(vectors.length, 2);
  assert.equal(calls[0].url, "http://127.0.0.1:11434/api/embed", "端点去尾斜杠");
  const failing = new OllamaEmbeddingClient("http://127.0.0.1:11434", "bge-m3", async () => ({ status: 500, json: {} }));
  await assert.rejects(failing.embed(["x"]), /HTTP 500/);
  const malformed = new OllamaEmbeddingClient("http://127.0.0.1:11434", "bge-m3", async () => ({
    status: 200,
    json: { embeddings: [["bad"]] },
  }));
  await assert.rejects(malformed.embed(["x"]), /格式非法/);
});

test("embedding：余弦相似度与文本哈希稳定", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0]), 0, "维度不一致不得因截断而满分");
  assert.equal(hashText("abc"), hashText("abc"));
  assert.notEqual(hashText("abc"), hashText("abd"));
});

test("embedding：客户端拒绝非回环端点，回环地址照常构造", () => {
  const fakeEmbed: RequestFn = async () => ({ status: 200, json: { embeddings: [] } });
  assert.throws(
    () => new OllamaEmbeddingClient("http://example.com:11434", "bge-m3", fakeEmbed),
    /回环/
  );
  assert.ok(new OllamaEmbeddingClient("http://localhost:11434", "bge-m3", fakeEmbed));
  assert.ok(new OllamaEmbeddingClient("http://127.0.0.1:11434", "bge-m3", fakeEmbed));
});

test("SemanticIndex embedding：按余弦排序并标记 matchSource", async () => {
  const ctx = fakeSemanticPlugin(
    { "a.md": "apple pie", "b.md": "banana bread" },
    { semanticEngine: "embedding" }
  );
  const index = new SemanticIndex(ctx.plugin, fakeEmbed);
  const hits = await index.search("apple");
  assert.equal(hits[0].path, "a.md");
  assert.equal(hits[0].matchSource, "embedding");
});

test("SemanticIndex embedding：客户端失败自动回退 TF-IDF 并记诊断", async () => {
  const ctx = fakeSemanticPlugin({ "a.md": "apple pie" }, { semanticEngine: "embedding" });
  const failing: RequestFn = async () => {
    throw new Error("connection refused");
  };
  const index = new SemanticIndex(ctx.plugin, failing);
  const hits = await index.search("apple");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].matchSource, "tf-idf");
  assert.ok(ctx.diagnostics.some((item) => /回退 TF-IDF/.test(item.message)));
});

test("诊断导出：只导出当前展示的前 100 条，超出时如实标注总数", () => {
  const records: DiagnosticRecord[] = Array.from({ length: 105 }, (_, index) => ({
    time: new Date(2026, 0, 1, 0, index).toISOString(),
    category: "storage",
    message: `m${index}`,
  }));
  const full = diagnosticExport(records);
  assert.equal(full.exported, 100);
  assert.equal(full.total, 105);
  const parsed = JSON.parse(full.text) as DiagnosticRecord[];
  assert.equal(parsed.length, 100);
  assert.equal(parsed[99].message, "m99");
  assert.equal(parsed[100], undefined, "未展示的记录不进入导出");

  const short = diagnosticExport(records.slice(0, 3));
  assert.equal(short.exported, 3);
  assert.equal(short.total, 3);
  assert.equal((JSON.parse(short.text) as DiagnosticRecord[]).length, 3);
});

test("SemanticIndex embedding：增量缓存只 embed 变化文件", async () => {
  const inputs: string[][] = [];
  const counting: RequestFn = async (options) => {
    const body = JSON.parse(options.body ?? "{}") as { input: string[] };
    inputs.push(body.input);
    return fakeEmbed(options);
  };
  const ctx = fakeSemanticPlugin({ "a.md": "apple", "b.md": "banana" }, { semanticEngine: "embedding" });
  const index = new SemanticIndex(ctx.plugin, counting);
  await index.search("apple");
  assert.equal(inputs.length, 2, "文档批 + 查询向量各一次请求");
  assert.deepEqual(
    [...inputs[0]].sort(),
    ["apple", "banana"],
    "两篇同批一次请求（顺序随 vault）"
  );
  ctx.fileStore.set("b.md", "banana bread updated");
  index.invalidate();
  await index.search("apple");
  assert.equal(inputs.length, 4, "第二次仅新增文档批 + 查询向量");
  assert.deepEqual(inputs[2], ["banana bread updated"], "只 embed 变化的 b.md");
});

test("SemanticIndex：默认 TF-IDF 不发 embedding 请求；embedding 结果同样过门禁", async () => {
  let calls = 0;
  const counting: RequestFn = async (options) => {
    calls += 1;
    return fakeEmbed(options);
  };
  const tfidf = new SemanticIndex(fakeSemanticPlugin({ "a.md": "apple" }).plugin, counting);
  const hits = await tfidf.search("apple");
  assert.equal(hits[0].matchSource, "tf-idf");
  assert.equal(calls, 0);

  const ctx = fakeSemanticPlugin(
    { "a.md": "apple", "private/x.md": "apple secret" },
    { semanticEngine: "embedding" }
  );
  const denied = new SemanticIndex(ctx.plugin, counting);
  // 先放开门禁建索引：private/x.md 的向量确实进了内存，后续只能靠逐条门禁拦住。
  const open = await denied.search("apple");
  assert.equal(open.some((hit) => hit.path === "private/x.md"), true, "建索引时未设黑名单");

  (ctx.plugin as any).store.settings.deniedFolders = "private";
  const results = await denied.search("apple");
  assert.equal(results.some((hit) => hit.path === "private/x.md"), false);

  // 显式失效重建后再查，同样不能命中。
  denied.invalidate();
  const rebuilt = await denied.search("apple");
  assert.equal(rebuilt.some((hit) => hit.path === "private/x.md"), false);
});

test("SemanticIndex：禁止标签的笔记不进语义索引（F7）", async () => {
  const { store: fileStore, vault } = (() => {
    const files: Record<string, string> = { "secret.md": "apple secret", "ok.md": "apple normal" };
    return {
      store: new Map(Object.entries(files)),
      vault: {
        getMarkdownFiles: () => Object.keys(files).map((p) => new TFileWithPath(p)),
        getAbstractFileByPath: (p: string) => (files[p] !== undefined ? new TFileWithPath(p) : null),
        cachedRead: async (f: { path: string }) => files[f.path] ?? "",
      },
    };
  })();
  const plugin = {
    store: { settings: settings({ deniedTags: "secret" }), logDiagnostic: () => {} },
    app: {
      vault,
      metadataCache: {
        getFileCache: (f: { path: string }) =>
          f.path === "secret.md" ? { tags: [{ tag: "#secret" }], frontmatter: {} } : undefined,
      },
    },
  } as never;
  const index = new SemanticIndex(plugin, fakeEmbed);
  const hits = await index.search("apple");
  assert.equal(hits.some((h) => h.path === "secret.md"), false, "带禁访标签的笔记不得出现在语义结果");
  assert.equal(hits.some((h) => h.path === "ok.md"), true);
  void fileStore;
});

test("P1-4：索引建好后新增禁止标签，查询结果立即排除该笔记", async () => {
  const files: Record<string, string> = { "secret.md": "apple secret", "ok.md": "apple normal" };
  const fileTags: Record<string, string[]> = {};
  const vault = {
    getMarkdownFiles: () => Object.keys(files).map((p) => new TFileWithPath(p)),
    getAbstractFileByPath: (p: string) => (files[p] !== undefined ? new TFileWithPath(p) : null),
    cachedRead: async (f: { path: string }) => files[f.path] ?? "",
  };
  const plugin = {
    store: { settings: settings({ deniedTags: "" }), logDiagnostic: () => {} },
    app: {
      vault,
      metadataCache: {
        getFileCache: (f: { path: string }) =>
          fileTags[f.path] ? { tags: fileTags[f.path].map((tag) => ({ tag })), frontmatter: {} } : undefined,
      },
    },
  } as never;
  const index = new SemanticIndex(plugin, fakeEmbed);
  const open = await index.search("apple");
  assert.equal(open.some((h) => h.path === "secret.md"), true, "建索引时未设禁止标签");

  fileTags["secret.md"] = ["#secret"];
  (plugin as any).store.settings.deniedTags = "secret";
  const results = await index.search("apple");
  assert.equal(results.some((h) => h.path === "secret.md"), false, "新增禁止标签后查询必须排除");
  assert.equal(results.some((h) => h.path === "ok.md"), true);
});

test("默认目录：日记 / 复盘 / 工作日志 / 知识 / 备份全部位于 Sediment/ 下", () => {
  assert.deepEqual(
    {
      dailyNoteFolder: DEFAULT_SETTINGS.dailyNoteFolder,
      reviewFolder: DEFAULT_SETTINGS.reviewFolder,
      workLogFolder: DEFAULT_SETTINGS.workLogFolder,
      knowledgeFolder: DEFAULT_SETTINGS.knowledgeFolder,
      backupFolder: DEFAULT_SETTINGS.backupFolder,
    },
    {
      dailyNoteFolder: "Sediment/daily",
      reviewFolder: "Sediment/reviews",
      workLogFolder: "Sediment/agent-logs",
      knowledgeFolder: "Sediment/knowledge",
      backupFolder: "Sediment/backups",
    }
  );
  // 迁移表的新旧值必须与默认值一一对应，避免只改一侧。
  for (const item of LEGACY_FOLDER_MIGRATIONS) {
    assert.equal(DEFAULT_SETTINGS[item.key], item.to);
  }
});

test("writeAtomic：rename 失败时回退直写并清理临时文件（F8）", async () => {
  const files = new Map<string, string>();
  const removed: string[] = [];
  let failRename = true;
  const adapter: BridgeAdapter = {
    exists: async (p: string) => files.has(p),
    mkdir: async () => {},
    list: async () => ({ files: [], folders: [] }),
    read: async (p: string) => files.get(p) ?? "",
    write: async (p: string, data: string) => { files.set(p, data); },
    rename: async () => { if (failRename) throw new Error("rename failed"); },
    remove: async (p: string) => { removed.push(p); files.delete(p); },
  };
  await writeAtomic(adapter, "decisions/a.json", "内容");
  assert.equal(files.get("decisions/a.json"), "内容", "rename 失败后目标仍被写入");
  assert.equal(removed.length, 1, "临时文件被清理");
  assert.ok(removed[0].includes(".tmp-"));

  // rename 失败但目标已存在（并发下另一路径已写）：直接返回，不覆盖。
  files.set("decisions/b.json", "已有");
  await writeAtomic(adapter, "decisions/b.json", "新内容");
  assert.equal(files.get("decisions/b.json"), "已有");

  // 无 rename 能力的 adapter：直接写。
  const simple = { ...adapter, rename: undefined };
  await writeAtomic(simple, "decisions/c.json", "直写");
  assert.equal(files.get("decisions/c.json"), "直写");
});

test("rebuildHistory：排除插件目录/Agent 笔记，只填空日期（F3）", async () => {
  const files = [
    { path: "notes/a.md", stat: { ctime: new Date("2026-11-01T10:00:00Z").getTime() }, body: "—\ncreated: 2026-11-01\n---\n你好世界" },
    { path: "Sediment/agent-logs/log.md", stat: { ctime: new Date("2026-11-02T10:00:00Z").getTime() }, body: "正文内容" },
    { path: "notes/agent.md", stat: { ctime: new Date("2026-11-03T10:00:00Z").getTime() }, body: "source: agent\n你好世界" },
    { path: "notes/empty.md", stat: { ctime: new Date("2026-11-04T10:00:00Z").getTime() }, body: "" },
    { path: "notes/existing.md", stat: { ctime: new Date("2026-11-05T10:00:00Z").getTime() }, body: "created: 2026-11-05\n你好世界" },
    { path: "notes/broken.md", stat: { ctime: new Date("2026-11-06T10:00:00Z").getTime() }, body: "正文内容" },
  ];
  const vault = {
    getMarkdownFiles: () => files.map((f) => ({ ...f })),
    cachedRead: async (f: { path: string }) => {
      if (f.path === "notes/broken.md") throw new Error("read failed");
      return files.find((x) => x.path === f.path)?.body ?? "";
    },
  };
  const days: Record<string, any> = {
    // 11-05 已有数据，不得被覆盖。
    "2026-11-05": { wordsAdded: 999, notesCreated: 9, edits: 0, tasksCompleted: 0, focusMinutes: 0 },
  };
  const store = {
    settings: { ...DEFAULT_SETTINGS },
    data: { days },
    updateDay: (key: string, cb: (d: any) => void) => {
      const d = days[key] ?? createEmptyDay();
      cb(d);
      days[key] = d;
    },
    recomputeContributions: () => {},
  };
  const result = await rebuildHistory(store as never, vault as never);
  assert.equal(result.scanned, 2, "只统计 notes/a.md 与 notes/existing.md");
  assert.equal(result.filledDays, 1, "只补 11-01（11-05 已有数据不覆盖）");
  assert.equal(days["2026-11-05"].wordsAdded, 999, "已有统计不被覆盖");
  assert.ok(days["2026-11-01"].notesCreated >= 1);
  assert.ok(!days["2026-11-02"] && !days["2026-11-03"] && !days["2026-11-04"]);
  assert.equal(result.skipped, 1, "读取失败的笔记计入 skipped（1.3）");
});

test("rebuildHistory：回填小时/目录/捕获分布，与 wordsAdded 同口径", async () => {
  const ctime = new Date("2026-11-01T10:00:00Z").getTime();
  const files = [
    { path: "notes/a.md", parent: { path: "notes" }, stat: { ctime }, body: "---\ncreated: 2026-11-01\n---\n" + "词".repeat(250) },
    { path: "notes/sub/b.md", parent: { path: "notes/sub" }, stat: { ctime }, body: "---\ncreated: 2026-11-01\n---\n短笔记" },
    { path: "root.md", parent: null, stat: { ctime }, body: "---\ncreated: 2026-11-01\n---\n根目录笔记" },
  ];
  const vault = {
    getMarkdownFiles: () => files.map((f) => ({ ...f })),
    cachedRead: async (f: { path: string }) => files.find((x) => x.path === f.path)?.body ?? "",
  };
  const days: Record<string, any> = {};
  const store = {
    settings: { ...DEFAULT_SETTINGS },
    data: { days },
    updateDay: (key: string, cb: (d: any) => void) => {
      const d = days[key] ?? createEmptyDay();
      cb(d);
      days[key] = d;
    },
    recomputeContributions: () => {},
  };
  const result = await rebuildHistory(store as never, vault as never);
  const day = days["2026-11-01"];
  const hour = new Date(ctime).getHours();
  const wordsOf = (path: string) => countWords(files.find((f) => f.path === path)?.body ?? "");
  assert.equal(result.words, day.wordsAdded);
  assert.equal(day.hourlyWords[hour], day.wordsAdded, "全部字数落到 ctime 所在小时");
  assert.equal(day.hourlyWords.reduce((a: number, b: number) => a + b, 0), day.wordsAdded, "小时分布合计等于当日字数");
  const folderWords = day.folderWords as Record<string, number>;
  assert.equal(folderWords["notes"], wordsOf("notes/a.md"));
  assert.equal(folderWords["notes/sub"], wordsOf("notes/sub/b.md"));
  assert.equal(folderWords["/"], wordsOf("root.md"), "根目录笔记按 / 归集");
  assert.equal(
    Object.values(folderWords).reduce((a, b) => a + b, 0),
    day.wordsAdded,
    "目录分布合计等于当日字数"
  );
  assert.equal(
    day.capturedWords,
    capturedPortion(wordsOf("notes/a.md")) + capturedPortion(wordsOf("notes/sub/b.md")) + capturedPortion(wordsOf("root.md")),
    "捕获字数按 tracker 的 capturedPortion 口径逐篇累加"
  );
});

test("rebuildHistory：并发读取笔记，读取峰值受限且统计与逐篇一致", async () => {
  const ctime = new Date("2026-11-01T10:00:00Z").getTime();
  const files = Array.from({ length: 24 }, (_, index) => ({
    path: `notes/n${index}.md`,
    parent: { path: "notes" },
    stat: { ctime },
    body: `---\ncreated: 2026-11-01\n---\n内容${index}`,
  }));
  let inFlight = 0;
  let peak = 0;
  const vault = {
    getMarkdownFiles: () => files.map((f) => ({ ...f })),
    cachedRead: async (f: { path: string }) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return files.find((x) => x.path === f.path)?.body ?? "";
    },
  };
  const days: Record<string, any> = {};
  const store = {
    settings: { ...DEFAULT_SETTINGS },
    data: { days },
    updateDay: (key: string, cb: (d: any) => void) => {
      const d = days[key] ?? createEmptyDay();
      cb(d);
      days[key] = d;
    },
    recomputeContributions: () => {},
  };
  const result = await rebuildHistory(store as never, vault as never);
  assert.equal(result.scanned, 24, "全部笔记都被统计");
  assert.ok(peak > 1, `读取应并发进行（实际峰值 ${peak}）`);
  assert.ok(peak <= 8, `并发读取需有上限，避免万级笔记一次性压垮（实际峰值 ${peak}）`);
  assert.equal(days["2026-11-01"].notesCreated, 24);
});

test("发版准备：按脚本自身位置解析仓库根，仓库外调用不再 ENOENT", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-release-"));
  try {
    const scripts = path.join(tmp, "scripts");
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(elsewhere, { recursive: true });
    for (const name of ["release-prepare.mjs", "release-changelog.mjs"]) {
      fs.copyFileSync(path.resolve(process.cwd(), "scripts", name), path.join(scripts, name));
    }
    fs.writeFileSync(path.join(tmp, "CHANGELOG.md"), "# 更新记录\n\n## [Unreleased]\n\n- 条目\n", "utf8");
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "demo", version: "1.2.0" }, null, 2) + "\n", "utf8");

    const run = spawnSync(process.execPath, [path.join(scripts, "release-prepare.mjs"), "1.3.0"], {
      cwd: elsewhere,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, `仓库外调用应成功：${run.stderr ?? ""}`);
    assert.match(fs.readFileSync(path.join(tmp, "CHANGELOG.md"), "utf8"), /## \[1\.3\.0\]/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).version, "1.3.0");
    assert.ok(!fs.existsSync(path.join(elsewhere, "CHANGELOG.md")), "不得在调用目录写文件");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("发版校验与更新记录提取：按脚本自身位置解析仓库根，仓库外调用不因找不到文件失败", () => {
  // verify-release 直接跑真实仓库：断言它不会因为「调用目录里没有仓库文件」而失败。
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-cwd-"));
  try {
    const verify = spawnSync(process.execPath, [path.resolve(process.cwd(), "scripts", "verify-release.mjs")], {
      cwd: elsewhere,
      encoding: "utf8",
    });
    assert.ok(
      !/ENOENT|no such file or directory/i.test(`${verify.stderr ?? ""}`),
      `仓库外调用不应因找不到仓库文件而失败：${verify.stderr ?? ""}`
    );

    // latest-changelog 用临时仓库验证：脚本必须读自己旁边的 CHANGELOG，而不是调用目录。
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-changelog-"));
    try {
      const scripts = path.join(tmp, "scripts");
      const cwdElsewhere = path.join(tmp, "elsewhere");
      fs.mkdirSync(scripts, { recursive: true });
      fs.mkdirSync(cwdElsewhere, { recursive: true });
      fs.copyFileSync(path.resolve(process.cwd(), "scripts", "latest-changelog.mjs"), path.join(scripts, "latest-changelog.mjs"));
      fs.writeFileSync(path.join(tmp, "CHANGELOG.md"), "# 更新记录\n\n## [9.9.9] - 2026-01-01\n\n- 临时仓库条目\n", "utf8");
      const run = spawnSync(process.execPath, [path.join(scripts, "latest-changelog.mjs"), "9.9.9"], {
        cwd: cwdElsewhere,
        encoding: "utf8",
      });
      assert.equal(run.status, 0, `仓库外调用应成功：${run.stderr ?? ""}`);
      assert.match(run.stdout, /## \[9\.9\.9\]/);
      assert.match(run.stdout, /临时仓库条目/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("打包：产物存在但为空时拒绝打包，不产出空 main.js 安装包", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-package-"));
  try {
    const scripts = path.join(tmp, "scripts");
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(path.join(tmp, "mcp-server"), { recursive: true });
    fs.copyFileSync(path.resolve(process.cwd(), "scripts", "package.mjs"), path.join(scripts, "package.mjs"));
    fs.writeFileSync(path.join(tmp, "main.js"), "", "utf8");
    fs.writeFileSync(path.join(tmp, "manifest.json"), "{}", "utf8");
    fs.writeFileSync(path.join(tmp, "styles.css"), "body{}", "utf8");
    fs.writeFileSync(path.join(tmp, "mcp-server", "index.mjs"), "export {};\n", "utf8");
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ version: "1.2.0" }), "utf8");

    const run = spawnSync(process.execPath, [path.join(scripts, "package.mjs")], { cwd: tmp, encoding: "utf8" });
    assert.notEqual(run.status, 0, "空产物必须让打包失败");
    assert.match(run.stderr ?? "", /main\.js/);
    assert.ok(!fs.existsSync(path.join(tmp, "dist", "sediment", "main.js")), "不得产出空安装包");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("MCP 冒烟：桥接输出出现非 JSON 行时报出可定位的失败，而不是裸 SyntaxError", () => {
  assert.deepEqual(parseJsonLines('{"id":1}\n{"id":2}\n'), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(parseJsonLines(""), []);
  assert.throws(
    () => parseJsonLines('{"id":1}\n启动日志：桥接已就绪\n{"id":2}\n'),
    /第 2 行.*启动日志：桥接已就绪/,
    "必须指出是第几行、原文是什么"
  );
});

test("parseEmbedOptions：非法 metric/weeks 回退默认（F12）", () => {
  assert.deepEqual(parseEmbedOptions("metric: wordsAdded\nweeks: 12"), { metric: "wordsAdded", weeks: 12 });
  assert.deepEqual(parseEmbedOptions("metric: bogus\nweeks: 2"), { metric: "contribution", weeks: 53 });
  assert.deepEqual(parseEmbedOptions("weeks: 99"), { metric: "contribution", weeks: 53 });
  assert.deepEqual(parseEmbedOptions("weeks: 12.9"), { metric: "contribution", weeks: 12 });
  assert.deepEqual(parseEmbedOptions("weeks: abc"), { metric: "contribution", weeks: 53 });
});

test("planFolderMigrations：只迁移仍是旧默认值的目录，自定义路径不动", () => {
  assert.deepEqual(
    planFolderMigrations(
      settings({
        dailyNoteFolder: "daily",
        reviewFolder: "reviews",
        workLogFolder: "agent-logs",
        knowledgeFolder: "knowledge",
        backupFolder: "sediment-backup",
      })
    ).map((item) => item.key),
    ["dailyNoteFolder", "reviewFolder", "workLogFolder", "knowledgeFolder", "backupFolder"]
  );
  assert.deepEqual(planFolderMigrations(settings()), [], "新默认值下无需迁移");
  assert.deepEqual(
    planFolderMigrations(settings({ dailyNoteFolder: "my/daily", knowledgeFolder: "knowledge" })).map((item) => item.key),
    ["knowledgeFolder"]
  );
  // 首尾斜杠、重复斜杠按归一化后的路径判断。
  assert.deepEqual(
    planFolderMigrations(settings({ reviewFolder: "/reviews/" })).map((item) => item.key),
    ["reviewFolder"]
  );
});

test("migrateLegacyFolders：逐文件移入 Sediment/、更新设置并清理空目录", async () => {
  const h = migrationHarness([
    "daily/2026-11-21.md",
    "daily/2026-11-20.md",
    "knowledge/技术/a.md",
    "notes/keep.md",
  ]);
  const s = settings({ dailyNoteFolder: "daily", knowledgeFolder: "knowledge" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.deepEqual(outcome.migrated.map((item) => item.key), ["dailyNoteFolder", "knowledgeFolder"]);
  assert.equal(outcome.movedFiles, 3);
  assert.equal(s.dailyNoteFolder, "Sediment/daily");
  assert.equal(s.knowledgeFolder, "Sediment/knowledge");
  // 按路径排序逐个移动，文件夹层级（技术/）保留。
  assert.deepEqual(h.renamed, [
    ["daily/2026-11-20.md", "Sediment/daily/2026-11-20.md"],
    ["daily/2026-11-21.md", "Sediment/daily/2026-11-21.md"],
    ["knowledge/技术/a.md", "Sediment/knowledge/技术/a.md"],
  ]);
  assert.equal(h.paths.has("daily/2026-11-20.md"), false);
  assert.equal(h.paths.has("Sediment/knowledge/技术/a.md"), true);
  assert.equal(h.paths.has("notes/keep.md"), true, "目录外文件不受影响");
  assert.deepEqual(h.removed, ["daily", "knowledge/技术", "knowledge"]);
  // 真实 Obsidian 的 rename 不建目录：必须先补建 Sediment/ 及各层目标目录。
  assert.equal(h.folders.has("Sediment"), true);
  assert.equal(h.folders.has("Sediment/daily"), true);
  assert.equal(h.folders.has("Sediment/knowledge/技术"), true, "子目录层级同样补建");
});

test("migrateLegacyFolders：旧目录不存在时只更新设置", async () => {
  const h = migrationHarness([]);
  const s = settings({ reviewFolder: "reviews" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.deepEqual(outcome.migrated.map((item) => item.key), ["reviewFolder"]);
  assert.equal(outcome.movedFiles, 0);
  assert.equal(s.reviewFolder, "Sediment/reviews");
});

test("migrateLegacyFolders：目标已有同名文件时整目录跳过，不移动任何文件", async () => {
  const h = migrationHarness(["daily/a.md", "daily/b.md", "Sediment/daily/a.md"]);
  const s = settings({ dailyNoteFolder: "daily" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.equal(outcome.migrated.length, 0);
  assert.equal(outcome.skipped.length, 1);
  assert.match(outcome.skipped[0].reason, /同名文件/);
  assert.equal(s.dailyNoteFolder, "daily", "冲突时设置保持旧值");
  assert.deepEqual(h.renamed, []);
});

test("migrateLegacyFolders：目标路径被同名文件占用时跳过", async () => {
  const h = migrationHarness(["daily/a.md", "Sediment/daily"]);
  const s = settings({ dailyNoteFolder: "daily" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.equal(outcome.skipped.length, 1);
  assert.match(outcome.skipped[0].reason, /被同名文件占用/);
  assert.equal(s.dailyNoteFolder, "daily");
});

test("migrateLegacyFolders：子目录目标被文件占用时跳过，不移动也不建目录", async () => {
  const h = migrationHarness(["daily/sub/a.md", "Sediment/daily/sub"]);
  const s = settings({ dailyNoteFolder: "daily" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.equal(outcome.skipped.length, 1);
  assert.match(outcome.skipped[0].reason, /Sediment\/daily\/sub/);
  assert.equal(outcome.migrated.length, 0);
  assert.equal(s.dailyNoteFolder, "daily");
  assert.deepEqual(h.renamed, []);
  assert.equal(h.paths.has("daily/sub/a.md"), true, "源文件原地保留");
});

test("migrateLegacyFolders：移动中途失败时回滚已移动文件，设置不变", async () => {
  const h = migrationHarness(["daily/a.md", "daily/b.md"], "Sediment/daily/b.md");
  const s = settings({ dailyNoteFolder: "daily" });

  const outcome = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });

  assert.equal(outcome.failed.length, 1);
  assert.match(outcome.failed[0].reason, /disk full/);
  assert.equal(outcome.migrated.length, 0);
  assert.equal(s.dailyNoteFolder, "daily");
  assert.deepEqual(h.renamed, [
    ["daily/a.md", "Sediment/daily/a.md"],
    ["Sediment/daily/a.md", "daily/a.md"],
  ]);
  assert.equal(h.paths.has("daily/a.md"), true);
  assert.equal(h.paths.has("daily/b.md"), true);
});

test("planFolderUndo：对调 from/to 并逆序执行", () => {
  const record = {
    at: "2026-11-23T00:00:00.000Z",
    items: [
      { key: "dailyNoteFolder", from: "daily", to: "Sediment/daily" },
      { key: "knowledgeFolder", from: "knowledge", to: "Sediment/knowledge" },
    ],
  };
  assert.deepEqual(planFolderUndo(record), [
    { key: "knowledgeFolder", from: "Sediment/knowledge", to: "knowledge" },
    { key: "dailyNoteFolder", from: "Sediment/daily", to: "daily" },
  ]);
});

test("undoFolderMigration：把目录搬回旧位置并还原设置", async () => {
  // 先正向迁移，再撤销，验证文件与设置都回到初始状态。
  const h = migrationHarness(["daily/a.md", "knowledge/技术/b.md"]);
  const s = settings({ dailyNoteFolder: "daily", knowledgeFolder: "knowledge" });
  const record = {
    at: "2026-11-23T00:00:00.000Z",
    items: [
      { key: "dailyNoteFolder", from: "daily", to: "Sediment/daily" },
      { key: "knowledgeFolder", from: "knowledge", to: "Sediment/knowledge" },
    ],
  };

  const forward = await migrateLegacyFolders({ settings: s, vault: h.vault, fileManager: h.fileManager });
  assert.equal(forward.migrated.length, 2);
  assert.equal(s.dailyNoteFolder, "Sediment/daily");

  const back = await undoFolderMigration({ settings: s, vault: h.vault, fileManager: h.fileManager }, record);
  assert.deepEqual(back.migrated.map((item) => item.key), ["knowledgeFolder", "dailyNoteFolder"]);
  assert.equal(s.dailyNoteFolder, "daily");
  assert.equal(s.knowledgeFolder, "knowledge");
  assert.equal(h.paths.has("daily/a.md"), true);
  assert.equal(h.paths.has("knowledge/技术/b.md"), true);
});

test("undoFolderMigration：目标已存在同名文件时该项跳过，设置不变", async () => {
  // Sediment/daily/a.md 已迁走，但旧 daily/a.md 又被重建 —— 撤销时目标冲突应跳过。
  const h = migrationHarness(["Sediment/daily/a.md", "daily/a.md"]);
  const s = settings({ dailyNoteFolder: "Sediment/daily" });
  const record = {
    at: "2026-11-23T00:00:00.000Z",
    items: [{ key: "dailyNoteFolder", from: "daily", to: "Sediment/daily" }],
  };
  const back = await undoFolderMigration({ settings: s, vault: h.vault, fileManager: h.fileManager }, record);
  assert.equal(back.skipped.length, 1);
  assert.equal(s.dailyNoteFolder, "Sediment/daily");
  assert.equal(h.paths.has("Sediment/daily/a.md"), true);
});

test("daily-notes-sync：folderEquals 归一化比较", () => {
  assert.equal(folderEquals("daily", "daily"), true);
  assert.equal(folderEquals("/daily/", "daily"), true);
  assert.equal(folderEquals("daily", "Sediment/daily"), false);
  assert.equal(folderEquals(null, "daily"), false);
});

test("daily-notes-sync：当前指向旧目录时改写，自定义路径不动", () => {
  function access(initial: string): DailyNotesFolderAccess & { value: string } {
    return {
      value: initial,
      get() { return this.value; },
      set(p: string) { this.value = p; return true; },
    };
  }
  const matching = access("daily");
  assert.equal(syncDailyNotesFolder(matching, "daily", "Sediment/daily"), "changed");
  assert.equal(matching.value, "Sediment/daily");

  const custom = access("my-journal");
  assert.equal(syncDailyNotesFolder(custom, "daily", "Sediment/daily"), "skipped");
  assert.equal(custom.value, "my-journal");

  assert.equal(syncDailyNotesFolder(null, "daily", "Sediment/daily"), "unavailable");
});

test("daily-notes-sync：createDailyNotesAccess 在无内部 API 时返回 null", () => {
  assert.equal(createDailyNotesAccess({}), null);
  assert.equal(createDailyNotesAccess(null), null);
  // 内部插件不存在时同样安全返回 null。
  const app = { internalPlugins: { getPluginById: () => undefined, plugins: {} } };
  assert.equal(createDailyNotesAccess(app), null);
});

test("daily-notes-sync：多形状读取/禁用插件降级/写入保存（F9）", () => {
  // config.folder 形状。
  const pluginCfg = { enabled: true, config: { folder: "daily" }, save: () => {} };
  const accessCfg = createDailyNotesAccess({ internalPlugins: { getPluginById: () => pluginCfg } });
  assert.ok(accessCfg);
  assert.equal(accessCfg!.get(), "daily");
  assert.equal(syncDailyNotesFolder(accessCfg, "daily", "Sediment/daily"), "changed");
  assert.equal(pluginCfg.config.folder, "Sediment/daily");

  // instance.options.folder 形状，带 saveData。
  let saved: unknown = null;
  const pluginInst = {
    enabled: true,
    instance: { options: { folder: "daily" }, saveData: (data: unknown) => { saved = data; } },
  };
  const accessInst = createDailyNotesAccess({ internalPlugins: { plugins: { "daily-notes": pluginInst } } });
  assert.ok(accessInst);
  assert.equal(accessInst!.get(), "daily");
  assert.equal(syncDailyNotesFolder(accessInst, "daily", "Sediment/daily"), "changed");
  assert.equal((saved as { folder: string }).folder, "Sediment/daily");

  // 禁用的插件 → null。
  const disabled = createDailyNotesAccess({
    internalPlugins: { getPluginById: () => ({ enabled: false, config: { folder: "daily" } }) },
  });
  assert.equal(disabled, null);

  // getPluginById 抛错 → 降级 null。
  const throwing = createDailyNotesAccess({
    internalPlugins: { getPluginById: () => { throw new Error("boom"); } },
  });
  assert.equal(throwing, null);
});

test("文件桥 schema：三类提案规范化与默认值", () => {
  const write = parseBridgeProposal("demo-1", {
    version: 1,
    agent: "opencode",
    tool: "write_note",
    args: { path: "notes/a.md", content: "正文" },
  });
  assert.equal(write.ok, true);
  if (write.ok) {
    assert.equal(write.proposal.tool, "write_note");
    assert.equal(write.proposal.agent, "opencode");
    assert.deepEqual(write.proposal.args, { path: "notes/a.md", content: "正文", mode: "create" });
  }

  const patch = parseBridgeProposal("demo-2", {
    agent: "claude",
    tool: "patch_note",
    args: { input: { path: "notes/a.md", find: "旧", content: "新", index: 0 } },
  });
  assert.equal(patch.ok, true);
  if (patch.ok) {
    assert.deepEqual((patch.proposal.args as any).input, {
      path: "notes/a.md",
      find: "旧",
      content: "新",
      index: 0,
    });
  }

  const knowledge = parseBridgeProposal("demo-3", {
    agent: "agent",
    tool: "add_knowledge",
    args: { input: { title: "标题", content: "正文", tags: ["agent"], links: ["某笔记"] } },
  });
  assert.equal(knowledge.ok, true);
  if (knowledge.ok) {
    assert.equal(knowledge.proposal.tool, "add_knowledge");
    assert.deepEqual(knowledge.proposal.args.input.tags, ["agent"]);
  }
});

test("文件桥 schema：拒绝非法工具、版本、id、字段与 dryRun", () => {
  const badTool = parseBridgeProposal("demo", { agent: "a", tool: "delete_note", args: {} });
  assert.equal(badTool.ok, false);

  const badVersion = parseBridgeProposal("demo", {
    version: 2,
    agent: "a",
    tool: "write_note",
    args: { path: "a.md", content: "" },
  });
  assert.equal(badVersion.ok, false);
  if (!badVersion.ok) assert.equal(badVersion.reason, "unsupported_version");

  const badId = parseBridgeProposal("../evil", { agent: "a", tool: "write_note", args: { path: "a.md", content: "" } });
  assert.equal(badId.ok, false);

  const mismatch = parseBridgeProposal("demo", {
    id: "other",
    agent: "a",
    tool: "write_note",
    args: { path: "a.md", content: "" },
  });
  assert.equal(mismatch.ok, false);

  const dryRun = parseBridgeProposal("demo", {
    agent: "a",
    tool: "patch_note",
    args: { input: { path: "a.md", find: "x", content: "y", dryRun: true } },
  });
  assert.equal(dryRun.ok, false);

  const noAnchor = parseBridgeProposal("demo", {
    agent: "a",
    tool: "patch_note",
    args: { input: { path: "a.md", content: "y" } },
  });
  assert.equal(noAnchor.ok, false);

  const badTags = parseBridgeProposal("demo", {
    agent: "a",
    tool: "add_knowledge",
    args: { input: { title: "t", content: "c", tags: [1] } },
  });
  assert.equal(badTags.ok, false);
});

test("文件桥：id/路径解析与 256KB UTF-8 上限", () => {
  assert.equal(isBridgeProposalId("demo-1"), true);
  assert.equal(isBridgeProposalId(".hidden"), false);
  assert.equal(isBridgeProposalId("a".repeat(65)), false);
  assert.equal(bridgeProposalIdFromPath(".obsidian/plugins/sediment/bridge/proposals/demo-1.json"), "demo-1");
  assert.equal(bridgeProposalIdFromPath(".obsidian/plugins/sediment/bridge/proposals/readme.txt"), null);
  assert.equal(bridgePendingId("demo-1"), "bridge-demo-1");
  assert.equal(bridgeTextTooLarge("a".repeat(256 * 1024)), false);
  assert.equal(bridgeTextTooLarge("a".repeat(256 * 1024 + 1)), true);
  assert.equal(bridgeTextTooLarge("中".repeat(90_000)), true);
});

test("文件桥：决策记录字段与截断", () => {
  const decision = buildBridgeDecision({
    id: "demo-1",
    pendingId: "bridge-demo-1",
    decision: "rejected",
    reason: "forbidden",
    agent: "opencode",
    tool: "write_note",
    path: "a.md",
    message: "x".repeat(800),
  });
  assert.equal(decision.version, 1);
  assert.equal(decision.decision, "rejected");
  assert.equal(decision.reason, "forbidden");
  assert.equal(decision.message?.length, 500);
  assert.ok(decision.time.includes("T"));
});

test("文件桥导入：auto 模式也强制挂起，采纳后按提案 agent 登记来源", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", knowledgeFolder: "Sediment/knowledge" });
  const result = await ctx.api.importBridgeProposal({
    id: "demo-1",
    agent: "opencode",
    tool: "write_note",
    args: { path: "Sediment/knowledge/a.md", content: "正文", mode: "create" },
  });
  assert.equal(ctx.files.has("Sediment/knowledge/a.md"), false, "提案不得自动落盘");
  assert.equal(result.pendingId, "bridge-demo-1");
  const record = ctx.pendingWrites[0];
  assert.equal(record.id, result.pendingId);
  assert.equal(record.source, "bridge");
  assert.equal(record.proposalId, "demo-1");
  assert.equal(record.agent, "opencode");
  assert.equal(record.tool, "write_note");
  assert.match(record.after, /agent: "opencode"/);
  await ctx.api.approvePendingWrite(result.pendingId);
  assert.match(ctx.files.get("Sediment/knowledge/a.md") ?? "", /agent: "opencode"/);
});

test("文件桥导入：待审 id 固定为 bridge-<提案 id>，不同提案互不冲突", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const first = await ctx.api.importBridgeProposal({
    id: "poll-1",
    agent: "opencode",
    tool: "write_note",
    args: { path: "notes/one.md", content: "甲", mode: "create" },
  });
  const second = await ctx.api.importBridgeProposal({
    id: "poll-2",
    agent: "claude",
    tool: "write_note",
    args: { path: "notes/two.md", content: "乙", mode: "create" },
  });
  assert.equal(first.pendingId, "bridge-poll-1");
  assert.equal(second.pendingId, "bridge-poll-2");
  assert.deepEqual(
    ctx.pendingWrites.map((item) => item.id).sort(),
    ["bridge-poll-1", "bridge-poll-2"],
    "两个提案必须各自留下独立待审项，且 id 不得是 pw-* 或互相覆盖"
  );
});

test("文件桥导入：patch_note 与 add_knowledge 挂起、预览、采纳", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { "notes/a.md": "hello world" });
  const patch = await ctx.api.importBridgeProposal({
    id: "p1",
    agent: "claude",
    tool: "patch_note",
    args: { input: { path: "notes/a.md", find: "world", content: "sediment" } },
  });
  assert.equal(ctx.pendingWrites[0].before, "hello world");
  assert.equal(ctx.pendingWrites[0].after, "hello sediment");
  assert.equal(ctx.pendingWrites[0].request.kind, "patch_note");
  await ctx.api.approvePendingWrite(patch.pendingId);
  assert.equal(ctx.files.get("notes/a.md"), "hello sediment");

  const knowledge = await ctx.api.importBridgeProposal({
    id: "k1",
    agent: "opencode",
    tool: "add_knowledge",
    args: { input: { title: "标题", content: "正文" } },
  });
  const knowledgeRecord = ctx.pendingWrites.find((item) => item.id === knowledge.pendingId);
  assert.ok(knowledgeRecord);
  assert.equal(knowledgeRecord.request.kind, "knowledge");
  assert.match(knowledgeRecord.path, /^Sediment\/knowledge\//);
  await ctx.api.approvePendingWrite(knowledge.pendingId);
  assert.match(ctx.files.get(knowledgeRecord.path) ?? "", /agent: opencode/);
});

test("文件桥导入：门禁失败不产生待审项", async () => {
  const denied = fakeConfirmPlugin({ agentWorkMode: "auto", deniedFolders: "secret" });
  await assert.rejects(
    denied.api.importBridgeProposal({
      id: "d1",
      agent: "a",
      tool: "write_note",
      args: { path: "secret/a.md", content: "x", mode: "create" },
    }),
    (error: unknown) => error instanceof ApiError && error.code === "FORBIDDEN"
  );
  assert.equal(denied.pendingWrites.length, 0);

  const readonly = fakeConfirmPlugin({ agentWorkMode: "auto", agentAllowCreate: false });
  await assert.rejects(
    readonly.api.importBridgeProposal({
      id: "d2",
      agent: "a",
      tool: "write_note",
      args: { path: "notes/a.md", content: "x", mode: "create" },
    }),
    (error: unknown) => error instanceof ApiError && error.code === "OPERATION_DENIED"
  );
  assert.equal(readonly.pendingWrites.length, 0);
});

test("文件桥决策钩子：采纳/驳回写回，MCP 记录不触发", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const calls: Array<{ id: string; decision: string; reason: string }> = [];
  ctx.plugin.fileBridge = {
    notifyDecision: (record: { id: string }, decision: string, reason: string) => {
      calls.push({ id: record.id, decision, reason });
    },
  };

  const approved = await ctx.api.importBridgeProposal({
    id: "a1",
    agent: "agent",
    tool: "write_note",
    args: { path: "notes/a.md", content: "x", mode: "create" },
  });
  await ctx.api.approvePendingWrite(approved.pendingId);
  assert.deepEqual(calls[0], { id: approved.pendingId, decision: "approved", reason: "user_approved" });

  const rejected = await ctx.api.importBridgeProposal({
    id: "r1",
    agent: "agent",
    tool: "write_note",
    args: { path: "notes/b.md", content: "y", mode: "create" },
  });
  ctx.api.rejectPendingWrite(rejected.pendingId);
  assert.deepEqual(calls[1], { id: rejected.pendingId, decision: "rejected", reason: "user_rejected" });

  const mcp = (await ctx.api.writeNote("notes/c.md", "z", "create")) as HoldResult;
  await ctx.api.approvePendingWrite(pendingIdOf(mcp));
  assert.equal(calls.length, 2, "MCP 待审记录不应触发文件桥决策");
});

test("文件桥导入：提案 agent 覆盖 args.input.agent（防冒充）", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const result = await ctx.api.importBridgeProposal({
    id: "spoof-1",
    agent: "opencode",
    tool: "add_knowledge",
    args: { input: { title: "冒充测试", content: "正文", agent: "spoofed" } },
  });
  const record = ctx.pendingWrites.find((item) => item.id === result.pendingId);
  assert.ok(record);
  assert.match(record.after, /agent: opencode/);
  assert.doesNotMatch(record.after, /agent: spoofed/);
  await ctx.api.approvePendingWrite(result.pendingId);
  const written = ctx.files.get(record.path) ?? "";
  assert.match(written, /agent: opencode/);
  assert.doesNotMatch(written, /agent: spoofed/);
});

test("文件桥轮询：合法提案导入、非法 JSON/越权写决策、已有决策与待审跳过", async () => {
  const ctx = fakeBridgeHarness();
  ctx.files.set(
    proposalPath("ok-1"),
    JSON.stringify({ agent: "opencode", tool: "write_note", args: { path: "notes/a.md", content: "x" } })
  );
  ctx.files.set(proposalPath("bad-json"), "{not json");
  ctx.files.set(
    proposalPath("decided-1"),
    JSON.stringify({ agent: "a", tool: "write_note", args: { path: "notes/b.md", content: "x" } })
  );
  ctx.files.set(decisionPath("decided-1"), "{}");
  ctx.files.set(
    proposalPath("pending-1"),
    JSON.stringify({ agent: "a", tool: "write_note", args: { path: "notes/c.md", content: "x" } })
  );
  ctx.pendingWrites.push({ id: "bridge-pending-1" });

  await ctx.bridge.scanNow();

  assert.equal(ctx.imported.length, 1);
  assert.equal(ctx.imported[0].id, "ok-1");
  const badDecision = JSON.parse(ctx.files.get(decisionPath("bad-json")) ?? "{}");
  assert.equal(badDecision.reason, "invalid_json");
  assert.equal(ctx.files.has(decisionPath("decided-1")), true);
  assert.equal(ctx.imported.some((item) => item.id === "decided-1"), false);
  assert.equal(ctx.imported.some((item) => item.id === "pending-1"), false);
});

test("文件桥轮询：门禁失败写 rejected 决策且不重复处理", async () => {
  const ctx = fakeBridgeHarness();
  let calls = 0;
  ctx.plugin.agentApi.importBridgeProposal = async () => {
    calls += 1;
    throw new ApiError("FORBIDDEN", "访问被拒绝", 403);
  };
  ctx.files.set(
    proposalPath("denied-1"),
    JSON.stringify({ agent: "a", tool: "write_note", args: { path: "secret/a.md", content: "x" } })
  );

  await ctx.bridge.scanNow();
  await ctx.bridge.scanNow();

  assert.equal(calls, 1, "失败提案不应每轮重试");
  const decision = JSON.parse(ctx.files.get(decisionPath("denied-1")) ?? "{}");
  assert.equal(decision.decision, "rejected");
  assert.equal(decision.reason, "forbidden");
  assert.equal(decision.pendingId, "bridge-denied-1");
});

test("文件桥轮询：队列满时不导入、不写决策", async () => {
  const ctx = fakeBridgeHarness();
  for (let index = 0; index < 100; index += 1) ctx.pendingWrites.push({ id: `pw-${index}` });
  ctx.files.set(
    proposalPath("wait-1"),
    JSON.stringify({ agent: "a", tool: "write_note", args: { path: "notes/a.md", content: "x" } })
  );

  await ctx.bridge.scanNow();

  assert.equal(ctx.imported.length, 0);
  assert.equal(ctx.files.has(decisionPath("wait-1")), false);
});

test("文件桥决策：采纳/驳回写回且不覆盖已有决策", async () => {
  const ctx = fakeBridgeHarness();
  const record: Record<string, any> = {
    id: "bridge-demo-9",
    time: new Date().toISOString(),
    tool: "write_note",
    agent: "opencode",
    path: "notes/a.md",
    request: { kind: "write_note", args: {} },
    before: "",
    after: "",
    source: "bridge",
    proposalId: "demo-9",
  };

  ctx.bridge.notifyDecision(record as never, "approved", "user_approved");
  await ctx.bridge.flushNow();
  const decision = JSON.parse(ctx.files.get(decisionPath("demo-9")) ?? "{}");
  assert.equal(decision.decision, "approved");
  assert.equal(decision.reason, "user_approved");
  assert.equal(decision.pendingId, "bridge-demo-9");

  ctx.bridge.notifyDecision(record as never, "rejected", "user_rejected");
  await ctx.bridge.flushNow();
  const stillApproved = JSON.parse(ctx.files.get(decisionPath("demo-9")) ?? "{}");
  assert.equal(stillApproved.decision, "approved", "已有决策不得覆盖");
});

test("文件桥决策：非法 proposalId 不拼接路径、不写决策文件", async () => {
  const ctx = fakeBridgeHarness();
  const record: Record<string, any> = {
    id: "bridge-evil",
    time: new Date().toISOString(),
    tool: "write_note",
    agent: "opencode",
    path: "notes/a.md",
    request: { kind: "write_note", args: {} },
    before: "",
    after: "",
    source: "bridge",
    proposalId: "../evil",
  };

  ctx.bridge.notifyDecision(record as never, "approved", "user_approved");
  await ctx.bridge.flushNow();

  assert.equal([...ctx.files.keys()].some((key) => key.includes("evil")), false, "非法 id 不得落盘");
  assert.ok(ctx.diagnostics.some((item) => item.category === "security"));
});

test("文件桥轮询：同一轮两条非法 JSON 都写决策（链式 flush 不丢条目）", async () => {
  const ctx = fakeBridgeHarness();
  ctx.files.set(proposalPath("bad-a"), "{not json");
  ctx.files.set(proposalPath("bad-b"), "[still not json");

  await ctx.bridge.scanNow();

  assert.equal(ctx.imported.length, 0);
  for (const id of ["bad-a", "bad-b"]) {
    const decision = JSON.parse(ctx.files.get(decisionPath(id)) ?? "{}");
    assert.equal(decision.decision, "rejected", `${id} 决策必须落盘`);
    assert.equal(decision.reason, "invalid_json");
  }
});

test("文件桥轮询：禁用后直接扫描不导入、不写决策", async () => {
  const ctx = fakeBridgeHarness();
  ctx.files.set(
    proposalPath("after-stop"),
    JSON.stringify({ agent: "a", tool: "write_note", args: { path: "notes/stop.md", content: "x" } })
  );

  ctx.bridge.stop();
  await ctx.bridge.scanNow();

  assert.equal(ctx.imported.length, 0, "禁用后不得导入");
  assert.equal(ctx.files.has(decisionPath("after-stop")), false, "禁用后不得写决策");
  assert.equal(ctx.pendingWrites.length, 0);
});

test("Agent 聚合：累计/24h/7d/活跃口径互不混淆，且不受 500 条流水上限影响", () => {
  const now = Date.parse("2026-11-21T12:00:00.000Z");
  const usage: AgentUsageMap = {};
  recordAgentUsage(usage, "qoder", new Date(now - 2 * 60_000).toISOString(), "search_notes", now);
  recordAgentUsage(usage, "qoder", new Date(now - 3 * 3600_000).toISOString(), "read_note", now);
  recordAgentUsage(usage, "qoder", new Date(now - 3 * 86400_000).toISOString(), "write_note", now);
  recordAgentUsage(usage, "qoder", new Date(now - 10 * 86400_000).toISOString(), "patch_note", now);
  const stat = usage.qoder;
  assert.equal(stat.total, 4, "累计数包含所有历史，即使小时/日期桶已过期");
  assert.equal(recentHourCount(stat, now), 2, "24h 只算当前小时与之前 23 个小时桶");
  assert.equal(recentDayCount(stat, now), 3, "7d 只算今天及之前 6 个本地日期");
  assert.equal(isAgentActive(stat, now), true, "2 分钟内调用过应视为活跃");
  assert.equal(stat.lastTool, "search_notes", "最近工具取时间最新的一次");
  assert.equal(totalAgentCalls(usage), 4);
});

test("Agent 聚合：超过 5 分钟不算活跃，空名字归到未署名键", () => {
  const now = Date.parse("2026-11-21T12:00:00.000Z");
  const usage: AgentUsageMap = {};
  recordAgentUsage(usage, "", new Date(now - 6 * 60_000).toISOString(), "list_notes", now);
  assert.equal(isAgentActive(usage[""], now), false);
  const summary = summarizeAgentUsage(usage, now);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].agent, "", "空 agent 保持独立键，由渲染层显示为未署名客户端");
  assert.equal(summary[0].active, false);
});

test("Agent 聚合：摘要按最近调用倒序，重建时取最新一条作为最近工具", () => {
  const now = Date.parse("2026-11-21T12:00:00.000Z");
  const older = new Date(now - 3600_000).toISOString();
  const newer = new Date(now - 60_000).toISOString();
  const usage = rebuildAgentUsage(
    [
      { time: newer, tool: "write_note", agent: "cursor", path: "" },
      { time: older, tool: "read_note", agent: "qoder", path: "" },
    ],
    now
  );
  assert.equal(usage.qoder.total, 1);
  assert.equal(usage.cursor.lastTool, "write_note");
  const summary = summarizeAgentUsage(usage, now);
  assert.deepEqual(summary.map((item) => item.agent), ["cursor", "qoder"]);
});

test("Agent 聚合：持久化形状异常时回退重建，单条坏数据被跳过", () => {
  assert.equal(sanitizeAgentUsage(null), null);
  assert.equal(sanitizeAgentUsage([]), null);
  const salvaged = sanitizeAgentUsage({
    qoder: { total: 3, lastAt: "x", lastTool: "search_notes", hours: { "1": 2 }, days: { "2026-11-21": 1 } },
    broken: { total: "3" },
  });
  assert.deepEqual(Object.keys(salvaged ?? {}), ["qoder"]);
  assert.deepEqual(salvaged?.qoder.hours, { "1": 2 });
});

test("Store.load：旧数据缺少聚合字段时按现有流水重建", async () => {
  const fakePlugin = {
    loadData: async () => ({
      version: 1,
      toolCalls: [
        { time: new Date().toISOString(), tool: "search_notes", agent: "qoder", path: "" },
      ],
    }),
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(fakePlugin);
  await store.load();
  assert.equal(store.data.agentUsage.qoder.total, 1);
  assert.equal(store.data.agentUsage.qoder.lastTool, "search_notes");
});

test("i18n：连接与调用状态卡新增英文条目已收录", () => {
  setLocale("en");
  try {
    assert.equal(t("客户端"), "Clients");
    assert.equal(t("近 24 小时"), "Last 24 hours");
    assert.equal(t("5 分钟内调用过"), "Active in the last 5 min");
    assert.equal(t("未署名客户端"), "Unattributed client");
  } finally {
    setLocale("zh");
  }
});

// ── 第二批修正：data.json 恢复不再复活旧快照与待审队列 / 术语统一 ──────────

test("恢复 data.json 备份：保留当前快照索引（磁盘缺失的剔除）并清空待审队列", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-restore-data-"));
  try {
    const backupsDir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(path.join(backupsDir, "snap-alive"), "现存快照", "utf8");
    const backupFolder = "Sediment/backups";
    const backupPath = `${backupFolder}/data-2026-11-20-083000-000-abcd.json`;
    const candidate = {
      version: 1,
      days: {},
      memos: [],
      workLogs: [],
      toolCalls: [],
      agentUsage: {},
      snapshots: [{ id: "snap-old", path: "notes/a.md", time: "2026-01-01T00:00:00.000Z", tool: "patch_note", agent: "agent" }],
      reviewedChanges: {},
      pendingWrites: [
        {
          id: "pw-old", time: "2026-01-01T00:00:00.000Z", tool: "patch_note", agent: "agent", path: "notes/a.md",
          request: { kind: "patch_note", args: {} }, before: "", after: "x",
        },
      ],
      writeDecisions: [],
      diagnostics: [],
      editSessions: {},
      focusSessions: [],
      settings: { ...DEFAULT_SETTINGS },
    };
    fs.mkdirSync(path.join(tmp, backupFolder), { recursive: true });
    fs.writeFileSync(path.join(tmp, backupPath), JSON.stringify(candidate), "utf8");
    let current: unknown = {
      ...candidate,
      snapshots: [
        { id: "snap-alive", path: "notes/b.md", time: "2026-12-01T00:00:00.000Z", tool: "patch_note", agent: "agent" },
        { id: "snap-gone", path: "notes/c.md", time: "2026-12-01T00:00:00.000Z", tool: "patch_note", agent: "agent" },
      ],
      pendingWrites: [
        {
          id: "pw-now", time: "2026-12-01T00:00:00.000Z", tool: "patch_note", agent: "agent", path: "notes/b.md",
          request: { kind: "patch_note", args: {} }, before: "", after: "y",
        },
      ],
    };
    const vault = {
      configDir: ".obsidian",
      adapter: {
        getFullPath: (p: string) => path.join(tmp, p),
        read: async (p: string) => fs.readFileSync(path.join(tmp, p), "utf8"),
        write: async (p: string, data: string) => {
          fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true });
          fs.writeFileSync(path.join(tmp, p), data, "utf8");
        },
      },
      getAbstractFileByPath: (p: string) => (fs.existsSync(path.join(tmp, p)) ? { path: p } : null),
      createFolder: async () => {},
      getFiles: () => [],
    };
    const plugin = {
      loadData: async () => current,
      saveData: async (data: unknown) => { current = data; },
      app: { vault, fileManager: { trashFile: async () => {} } },
      refreshViews: () => {},
    } as unknown as ConstructorParameters<typeof Store>[0];
    const store = new Store(plugin);
    await store.load();
    const messages = noticeMessages;
    messages.length = 0;
    await store.restoreDataBackup("data-2026-11-20-083000-000-abcd.json");
    assert.deepEqual(store.data.pendingWrites, [], "待审队列必须清空，不能复活备份里的旧待审项");
    assert.deepEqual(
      store.data.snapshots.map((snapshot) => snapshot.id),
      ["snap-alive"],
      "快照索引保留当前值，并剔除磁盘上已不存在的条目"
    );
    assert.ok(
      messages.some((message) => message.includes("待审") && message.includes("快照")),
      "恢复后必须给出明确提示"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("术语统一：笔记侧回退不再用「恢复副本」，审核卡为写入审查、事件流为变更时间线", () => {
  const audit = fs.readFileSync(path.join(process.cwd(), "src", "features", "audit.ts"), "utf8");
  assert.ok(!audit.includes("恢复副本"), "笔记回退侧不得再出现「恢复副本」");
  const agentSection = fs.readFileSync(
    path.join(process.cwd(), "src", "views", "dashboard", "sections", "agent.ts"),
    "utf8"
  );
  assert.ok(!agentSection.includes("变更对比"), "差异入口不得再用「变更对比」别名");
  assert.ok(agentSection.includes('t("写入审查")'), "审查列表卡必须叫「写入审查」");
  const timeline = fs.readFileSync(
    path.join(process.cwd(), "src", "views", "dashboard", "sections", "agent-timeline.ts"),
    "utf8"
  );
  assert.ok(timeline.includes('t("变更时间线")'), "事件流卡标题必须叫「变更时间线」");
  assert.ok(!timeline.includes('t("变更记录")'), "事件流卡不得再叫「变更记录」");
  assert.ok(timeline.includes("decisions: DECISIONS_CAP"), "时间线头部审批决定上限读取共享常量");

  const previous = getLocale();
  setLocale("en");
  try {
    assert.equal(t("采纳写入"), "Approve & write");
    assert.equal(t("已采纳"), "Approved");
    assert.equal(t("已采纳，写入已落盘"), "Approved; write applied to disk");
    assert.equal(t("采纳并归档"), "Approve & archive");
    assert.equal(t("回退"), "Revert");
    assert.equal(t("已回退"), "Reverted");
    assert.equal(t("差异"), "Diff");
  } finally {
    setLocale(previous);
  }
});

// ── 专注时长采集开关：store.settings.focusTrackingEnabled 是唯一总闸 ──

/** 状态栏文本里只要出现 mm:ss 就说明还在对外显示计时。 */
const hasTimingText = (texts: string[]): boolean => texts.some((text) => /\d{2}:\d{2}/.test(text));

test("专注采集总闸：关闭时 start/toggle/skip 都不启动计时，tick 不记账，状态栏不显示计时", () => {
  const h = pomodoroHarness(null, undefined, undefined, { focusTrackingEnabled: false });
  h.manager.start();
  h.manager.toggle();
  h.manager.skip();
  assert.equal(h.manager.state().running, false, "关闭采集后任何入口都不得启动计时");
  assert.equal(h.store.data.pomodoro, null, "关闭时不得写入持久化状态");
  assert.equal(hasTimingText(h.statusTexts), false, `状态栏不得显示计时：${JSON.stringify(h.statusTexts)}`);

  // 即使时间流逝到「本该到期」，tick 也不得记账。
  h.setNow(h.getNow() + 26 * 60_000);
  h.tick();
  assert.deepEqual(h.days, {}, "关闭时不得写 day.focusMinutes");
  assert.deepEqual(h.sessions, [], "关闭时不得新增 focusSessions");
  assert.equal(h.manager.state().completed, 0, "关闭时不得累加完成计数");
});

test("专注采集总闸：关闭时 complete 本身也不写 focusMinutes、不新增 focusSessions", () => {
  const h = pomodoroHarness(null, undefined, undefined, { focusTrackingEnabled: false });
  // 直接打私有 complete：验证记账路径自己有兜底闸门，而不只靠 tick / restore 挡住。
  const internals = h.manager as unknown as { complete(silent?: boolean, completedAt?: number): void };
  internals.complete(false);
  assert.deepEqual(h.days, {}, "关闭时不得写 day.focusMinutes");
  assert.deepEqual(h.sessions, [], "关闭时不得新增 focusSessions");
  assert.equal(h.manager.state().completed, 0);
  assert.equal(h.store.data.pomodoro, null, "关闭时不得写入持久化状态");
});

test("专注采集总闸：运行中关闭开关立即停机且不记账，并清掉持久化的进行中会话", () => {
  const h = pomodoroHarness();
  h.manager.start();
  assert.equal(h.manager.state().running, true, "开关开启时行为与原来一致");
  assert.equal(h.store.data.pomodoro?.running, true);

  // 用户在设置里关掉采集：会话必须立刻停掉，且这段时间的流逝不得补记。
  h.store.settings.focusTrackingEnabled = false;
  h.setNow(h.getNow() + 26 * 60_000);
  h.tick();
  assert.equal(h.manager.state().running, false, "关闭后立即停机");
  assert.deepEqual(h.days, {}, "关闭后不得补记 focusMinutes");
  assert.deepEqual(h.sessions, [], "关闭后不得新增 focusSessions");
  assert.equal(h.store.data.pomodoro, null, "持久化的进行中会话必须清掉，避免重启后被恢复");
  assert.equal(hasTimingText(h.statusTexts.slice(-1)), false, "停机后状态栏不得再显示计时");

  // 重新打开开关：行为与现在完全一致（新会话照常记账）。
  h.store.settings.focusTrackingEnabled = true;
  h.manager.start();
  assert.equal(h.manager.state().running, true);
  h.setNow(h.getNow() + 26 * 60_000);
  h.tick();
  assert.equal(h.days[dateKey(new Date(h.getNow()))]?.focusMinutes, 25, "重新开启后照常记账");
  assert.equal(h.sessions.length, 1);
  assert.equal(h.manager.state().completed, 1);
});

test("专注采集总闸：关闭时 restore 不恢复进行中会话，离开期间到期也不补记", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const saved: PersistedPomodoro = {
    mode: "focus",
    remaining: 1500,
    running: true,
    completed: 2,
    savedAt: now - 60_000,
    startedAt: now - 60_000,
    startRemaining: 1500,
    instanceId: "previous-instance",
    heartbeatAt: now - 60_000, // 心跳已过期：不判为另一存活实例
  };
  const h = pomodoroHarness(saved, now, undefined, { focusTrackingEnabled: false });
  assert.equal(h.manager.state().running, false, "关闭时不得恢复进行中的会话");
  assert.equal(h.manager.state().completed, 0, "关闭时不得恢复任何会话状态");
  assert.equal(h.store.data.pomodoro, null, "持久化的进行中会话必须清掉");
  assert.deepEqual(h.days, {}, "关闭时不得补记 focusMinutes");
  assert.deepEqual(h.sessions, [], "关闭时不得新增 focusSessions");
  assert.equal(hasTimingText(h.statusTexts), false, `状态栏不得显示计时：${JSON.stringify(h.statusTexts)}`);
});

test("专注采集总闸：关闭时不干扰另一存活实例的持久化记录", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const saved: PersistedPomodoro = {
    mode: "focus",
    remaining: 1500,
    running: true,
    completed: 0,
    savedAt: now - 5_000,
    startedAt: now - 5_000,
    startRemaining: 1500,
    instanceId: "other-instance",
    heartbeatAt: now - 5_000, // 5s 前有心跳 → 另一实例仍存活
  };
  const h = pomodoroHarness(saved, now, undefined, { focusTrackingEnabled: false });
  assert.equal(h.store.data.pomodoro?.instanceId, "other-instance", "不得清掉另一存活实例的记录");
  assert.equal(h.manager.state().running, false);
  assert.equal(h.manager.state().disabled, false, "关闭采集时不做多开检测、不弹禁用提示");
});

test("专注采集总闸：开关打开时原有行为完全不变（restore / 状态栏 / 完成记账）", () => {
  const now = new Date(2026, 10, 20, 9, 0, 0).getTime();
  const saved: PersistedPomodoro = {
    mode: "focus",
    remaining: 1500,
    running: true,
    completed: 2,
    savedAt: now - 100_000,
    startedAt: now - 100_000,
    startRemaining: 1500,
    instanceId: "previous-instance",
    heartbeatAt: now - 100_000,
  };
  const h = pomodoroHarness(saved, now);
  // 恢复：运行中，剩余时间按真实流逝扣减。
  assert.equal(h.manager.state().running, true);
  assert.equal(h.manager.state().remaining, 1500 - 100);
  assert.equal(h.manager.state().completed, 2);
  assert.equal(hasTimingText(h.statusTexts), true, "开启时状态栏照常显示计时");
  // 到期照常补记。
  h.setNow(now + 26 * 60_000);
  h.tick();
  assert.equal(h.sessions.length, 1);
  assert.equal(h.sessions[0].minutes, 25);
  assert.equal(h.manager.state().completed, 3);
});

