// core — 从 unit.test.ts 拆出，helpers 来自 ../helpers
import { test } from "node:test";
import assert from "node:assert/strict";
import { Notice, TFile, type Plugin } from "obsidian";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { runNodeSync } from "../../scripts/node-fixture.mjs";
import { contentHash } from "../../src/utils/hash";
import { configureAgent as configureAgentNative, configSnippet, isAgentConfigured as isAgentConfiguredNative, redactConfigBackup, resolveBridgePath as resolveBridgePathNative, type AgentTarget } from "../../src/agent/setup";
const configureAgent = (plugin: Parameters<typeof configureAgentNative>[0], target: AgentTarget) => configureAgentNative(plugin, target, [target]);
const isAgentConfigured = (target: AgentTarget) => isAgentConfiguredNative(target, [target]);
const resolveBridgePath = (plugin: Parameters<typeof resolveBridgePathNative>[0], target?: AgentTarget) => resolveBridgePathNative(plugin, target, target ? [target] : undefined);
import * as setupNs from "../../src/agent/setup";
import { BRIDGE_SOURCE } from "../../src/agent/bridge-source";
import {
  computeContribution,
  createEmptyDay,
  DEFAULT_SETTINGS,
  isActiveDay,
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
  parseDailyNoteDate,
  hhmm,
  localHHmm,
  localStamp,
  isSameLocalDay,
} from "../../src/utils/dates";
import { countWords, countCheckedTasks, noteDateKey, Tracker } from "../../src/tracker";
import { PomodoroManager, type PomodoroStorage } from "../../src/features/pomodoro";
import { MemoManager } from "../../src/features/memo";
import { buildWeeklyReview } from "../../src/features/review";
import SedimentPlugin from "../../src/main";
import { normalizeFolder } from "../../src/utils/vault";
import { TaskManager } from "../../src/features/tasks";
import { buildStatsCsv, buildExportJson, DEFAULT_EXPORT_OPTIONS, exportData } from "../../src/features/export";
import { todayLine } from "../../src/features/embed";
import { Store } from "../../src/data/store";
import { migrateReviewKeys } from "../../src/features/review-keys";
import {
  isAgentActive,
  MAX_AGENT_KEYS,
  rebuildAgentUsage,
  recentDayCount,
  recentHourCount,
  recordAgentUsage,
  sanitizeAgentUsage,
  summarizeAgentUsage,
  totalAgentCalls,
} from "../../src/data/agent-usage";
import { trimDiagnostics } from "../../src/data/store-sanitize";
import { uninstallMcp } from "../../src/features/uninstall";
import { AgentApi, ApiError, safeAgentPath, stampAgentProvenance } from "../../src/agent/api";
import { FileBridge } from "../../src/features/file-bridge";
import { reconcilePendingWrites, markStaleByPaths } from "../../src/agent/reconcile";
import { SemanticIndex, tokenizeSemanticText } from "../../src/agent/semantic";
import { AgentServer, sanitizeServerError, tokensMatch } from "../../src/agent/server";
import { idempotencyKey, redactAuditPath, redactSecrets } from "../../src/agent/security";
import { computeDiff, computeDiffResult } from "../../src/ui/diff-modal";
import { corruptFields, normalizeSettings } from "../../src/data/store-sanitize";
import { barChart, escapeAttr, goalRing, mean, multiLine, referenceLines, ring, sparkline } from "../../src/utils/charts";
import { aggregateStrata, listMonths, recentStrataRange } from "../../src/utils/strata";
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
  pendingReviewChanges,
  reviewBadgeCount,
  toolDisplayName,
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
} from "../../src/features/folder-migration";
import {
  bridgePendingId,
  bridgeProposalIdFromPath,
  bridgeTextTooLarge,
  buildBridgeDecision,
  isBridgeProposalId,
  parseBridgeProposal,
} from "../../src/agent/bridge-schema";
import { TFileWithPath, day, settings, accessSettings, fakeStore, LayoutFn, layoutFn, fakeSetupPlugin, openCodeTarget, fakeVault, fakePluginWith, fakeAgentPlugin, TFileStub, asApiError, HoldResult, memoryVault, fakeConfirmPlugin, pendingIdOf, newTFile, noticeMessages, fakeClock, trackerHarness, pomodoroHarness, memoryStorage, memoHarness, rawHttp, seedAgentMemo, pendingRecord, fakeHealthPlugin, fakeSemanticPlugin, fakeEmbed, migrationHarness, fakeBridgeHarness, proposalPath, decisionPath } from "../helpers";
import { readBackup, readBackupResult, restoreBackup } from "../../src/features/audit";
import { assertNoExternalSymlink } from "../../src/agent/api";
import { findSection, applyFrontmatterUpdate } from "../../src/agent/api-helpers";
import { hasYamlServer, removeTomlServer, removeYamlServer, upsertYamlServer } from "../../src/agent/config-formats";
import { installAgentsGuide, AGENTS_GUIDE } from "../../src/features/agents-guide";

// 内嵌规则须与 examples/AGENTS.md 正文一致（去掉 HTML 注释块后）。
function stripHtmlComment(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
test("computeContribution：默认权重下分项之和等于总分", () => {
  const d = day({ notesCreated: 1, edits: 1, tasksCompleted: 1, wordsAdded: 100, focusMinutes: 25 });
  // 2 + 1 + 1 + floor(100/100)=1 + floor(25/25)=1 = 6
  assert.equal(computeContribution(d, settings({ contributionDailyCap: 0 })), 6);
});

test("computeContribution：词数与专注分钟向下取整", () => {
  const d = day({ wordsAdded: 150, focusMinutes: 49 });
  // floor(150/100)=1 + floor(49/25)=1 = 2
  assert.equal(computeContribution(d, settings({ contributionDailyCap: 0 })), 2);
});

test("computeContribution：单日封顶截断", () => {
  const d = day({ notesCreated: 100, wordsAdded: 100000 });
  assert.equal(computeContribution(d, settings({ contributionDailyCap: 120 })), 120);
});

test("computeContribution：封顶为 0 表示不封顶", () => {
  const d = day({ notesCreated: 100 });
  assert.equal(computeContribution(d, settings({ contributionDailyCap: 0 })), 200);
});

test("computeContribution：自定义权重生效", () => {
  const d = day({ notesCreated: 2, edits: 3, tasksCompleted: 4, wordsAdded: 200, focusMinutes: 50 });
  const s = settings({
    contributionDailyCap: 0,
    weightNotesCreated: 5,
    weightEdits: 2,
    weightTasks: 3,
    wordsPerPoint: 50,
    focusMinutesPerPoint: 10,
  });
  // 2*5 + 3*2 + 4*3 + floor(200/50)=4 + floor(50/10)=5 = 10+6+12+4+5 = 37
  assert.equal(computeContribution(d, s), 37);
});

test("computeContribution：空白天得 0 分", () => {
  assert.equal(computeContribution(createEmptyDay(), DEFAULT_SETTINGS), 0);
});

test("dates：dateKey 补零", () => {
  assert.equal(dateKey(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(dateKey(new Date(2026, 10, 19)), "2026-11-19");
});

test("dates：parseKey 与 dateKey 往返一致", () => {
  const key = "2026-03-09";
  assert.equal(dateKey(parseKey(key)), key);
});

test("dates：addDays 跨月边界", () => {
  assert.equal(dateKey(addDays(new Date(2026, 0, 31), 1)), "2026-02-01");
  assert.equal(dateKey(addDays(new Date(2026, 11, 31), 1)), "2027-01-01");
});

test("dates：startOfWeek 落在指定起始日且不晚于当天", () => {
  const d = new Date(2026, 10, 19);
  for (const weekStart of [0, 1] as const) {
    const start = startOfWeek(d, weekStart);
    assert.equal(start.getDay(), weekStart);
    assert.ok(start.getTime() <= d.getTime());
    assert.ok(d.getTime() - start.getTime() < 7 * 86400000);
    assert.equal(dateKey(endOfWeek(d, weekStart)), dateKey(addDays(start, 6)));
  }
});

test("dates：lastNDays 长度与从早到晚顺序", () => {
  const keys = lastNDays(7, new Date(2026, 10, 19));
  assert.equal(keys.length, 7);
  assert.equal(keys[6], "2026-11-19");
  assert.equal(keys[0], "2026-11-13");
  assert.deepEqual([...keys].sort(), keys);
});

test("dates：eachDay 含两端", () => {
  const keys = eachDay(new Date(2026, 0, 1), new Date(2026, 0, 3));
  assert.deepEqual(keys, ["2026-01-01", "2026-01-02", "2026-01-03"]);
});

test("dates：formatDailyNoteName 替换占位符", () => {
  assert.equal(formatDailyNoteName("YYYY/MM/DD", new Date(2026, 0, 5)), "2026/01/05");
  // 不补零的 M/D 也要生效，不能留下字面量。
  assert.equal(formatDailyNoteName("YYYY-M-D", new Date(2026, 0, 5)), "2026-1-5");
});

test("dates：parseDailyNoteDate 从日记路径反解日期，目录/格式不匹配或日期非法时为 null", () => {
  assert.equal(parseDailyNoteDate("Daily/2026-12-04.md", "Daily", "YYYY-MM-DD"), "2026-12-04");
  assert.equal(parseDailyNoteDate("2026-1-5.md", "", "YYYY-M-D"), "2026-01-05");
  assert.equal(parseDailyNoteDate("Daily/2026-12-04.md", "Journal", "YYYY-MM-DD"), null);
  assert.equal(parseDailyNoteDate("Daily/2026/12/04.md", "Daily", "YYYY-MM-DD"), null);
  // 2026-02-31 不能被 Date 静默归一化成 3 月。
  assert.equal(parseDailyNoteDate("Daily/2026-02-31.md", "Daily", "YYYY-MM-DD"), null);
  assert.equal(parseDailyNoteDate("Daily/notes-2026-12-04.md", "Daily", "YYYY-MM-DD"), null);
});

test("dates：hhmm 补零", () => {
  assert.equal(hhmm(new Date(2026, 0, 1, 9, 5)), "09:05");
});

test("dates：localHHmm/localStamp 把 UTC 时间转成本地时间", () => {
  const d = new Date(2026, 0, 1, 9, 5, 7);
  const iso = d.toISOString();
  assert.equal(localHHmm(iso), "09:05");
  assert.equal(localStamp(iso), "2026-01-01 09:05");
  assert.equal(localStamp(iso, true), "2026-01-01 09:05:07");
});

test("dates：isSameLocalDay 按本地日期判定", () => {
  const d = new Date(2026, 0, 1, 0, 30);
  assert.equal(isSameLocalDay(d.toISOString(), "2026-01-01"), true);
  assert.equal(isSameLocalDay(d.toISOString(), "2026-01-02"), false);
});

test("charts：mean 空数组返回 0，正常求均值", () => {
  assert.equal(mean([]), 0);
  assert.equal(mean([2, 4, 6]), 4);
});

test("charts：barChart 生成 SVG 且按值数量画柱", () => {
  const svg = barChart([1, 2, 3]);
  assert.match(svg, /<svg class="sd-chart"/);
  assert.equal((svg.match(/<rect /g) ?? []).length, 3);
});

test("charts：referenceLines 过滤 value<=0 并输出标签", () => {
  const svg = referenceLines([{ value: 5, label: "均值" }, { value: 0, label: "隐藏" }], 10, 100, 50, 5);
  assert.match(svg, /均值/);
  assert.doesNotMatch(svg, /隐藏/);
});

test("charts：ring 按 active/total 输出比例", () => {
  assert.match(ring(3, 4), /class="sd-ring"/);
  assert.match(ring(3, 4), />3</);
});

test("access：isPathDenied 命中目录及子路径", () => {
  assert.equal(isPathDenied("私有", "私有,归档/secret"), true);
  assert.equal(isPathDenied("私有/日记.md", "私有,归档/secret"), true);
  assert.equal(isPathDenied("公开", "私有,归档/secret"), false);
});

test("access：大小写不敏感（Windows NTFS 与校验口径一致）", () => {
  assert.equal(isPathDenied("private/x.md", "Private"), true);
  assert.equal(isPathDenied("PRIVATE/deep/x.md", "private"), true);
  const allowlist = {
    ...accessSettings,
    agentAccessMode: "allowlist" as const,
    agentAllowedFolders: "Work",
  };
  assert.equal(isPathAllowedByMode("work/x.md", allowlist), true);
  assert.equal(isPathAllowedByMode("WORK/deep/x.md", allowlist), true);
  assert.equal(isPathAllowedByMode("其他/x.md", allowlist), false);
});

test("access：isOperationAllowed 按设置判定", () => {
  assert.equal(isOperationAllowed("read", accessSettings), true);
  assert.equal(isOperationAllowed("patch", accessSettings), false);
});

test("access：未知 work mode 即使写入开关为 true 也按只读执行", () => {
  const s = {
    ...accessSettings,
    agentWorkMode: "yolo" as never,
    agentAllowCreate: true,
    agentAllowPatch: true,
    agentAllowOverwrite: true,
  };
  assert.equal(isOperationAllowed("read", s), true, "未知模式至少保留读取");
  assert.equal(isOperationAllowed("create", s), false);
  assert.equal(isOperationAllowed("patch", s), false);
  assert.equal(isOperationAllowed("overwrite", s), false);
});

test("normalizeSettings：未知工作模式回落只读，加载后不能越权写入", () => {
  const normalized = normalizeSettings({ agentWorkMode: "yolo", agentAllowPatch: true });
  assert.equal(normalized.agentWorkMode, "readonly");
  assert.equal(isOperationAllowed("patch", normalized), false);
});

test("access：allowlist 模式只放行白名单目录", () => {
  const allowlist = {
    ...accessSettings,
    agentAccessMode: "allowlist" as const,
    agentAllowedFolders: "知识,日记",
  };
  assert.equal(isPathAllowedByMode("知识/a.md", allowlist), true);
  assert.equal(isPathAllowedByMode("其他/a.md", allowlist), false);
  assert.equal(isPathAllowedByMode("私有/a.md", allowlist), false);
});

test("access：listCategories 与 inferCategory", () => {
  assert.deepEqual(listCategories("技术, 项目,,灵感"), ["技术", "项目", "灵感"]);
  assert.equal(inferCategory("周报", "", [], ["技术", "项目"]), "复盘");
  assert.equal(inferCategory("随手记", "", [], ["灵感"]), "灵感");
});

test("countWords：中文按字计", () => {
  assert.equal(countWords("你好世界"), 4);
});

test("countWords：英文按词计", () => {
  assert.equal(countWords("hello world foo"), 3);
});

test("countWords：中英混合分别计数", () => {
  // 你好世界 = 4 字，hello = 1 词
  assert.equal(countWords("你好 hello 世界"), 5);
});

test("countWords：空串为 0", () => {
  assert.equal(countWords(""), 0);
});

test("countCheckedTasks：只数已勾选的待办", () => {
  const text = "- [x] done\n- [ ] todo\n* [X] done2\n+ [ ] todo2\n普通文本";
  assert.equal(countCheckedTasks(text), 2);
});

test("noteDateKey：优先 frontmatter created", () => {
  const text = "---\ncreated: 2020-05-01\ntags: [a]\n---\n正文";
  assert.equal(noteDateKey(text, new Date(2026, 10, 19)), "2020-05-01");
});

test("noteDateKey：date 字段亦可", () => {
  const text = "---\ndate: 2019-12-31\n---\n正文";
  assert.equal(noteDateKey(text, new Date(2026, 10, 19)), "2019-12-31");
});

test("noteDateKey：非法日期回退创建时间", () => {
  const text = "---\ncreated: 2026-13-40\n---\n正文";
  assert.equal(noteDateKey(text, new Date(2026, 10, 19)), "2026-11-19");
});

test("noteDateKey：无 frontmatter 回退创建时间", () => {
  assert.equal(noteDateKey("没有 frontmatter", new Date(2026, 10, 19)), "2026-11-19");
});

test("normalizeFolder：去掉首尾与重复斜杠", () => {
  assert.equal(normalizeFolder("/a/b/"), "a/b");
  assert.equal(normalizeFolder("a//b"), "a/b");
  assert.equal(normalizeFolder(""), "");
});

test("normalizeFolder：解析 . / .. 段与反斜杠，不越出库根", () => {
  assert.equal(normalizeFolder("../../escape"), "escape");
  assert.equal(normalizeFolder("a/../b"), "b");
  assert.equal(normalizeFolder("..\\secret"), "secret");
  assert.equal(normalizeFolder("./a/./b/"), "a/b");
  assert.equal(normalizeFolder(".."), "");
});

test("export：默认脱敏不含正文/路径/令牌", () => {
  const json = buildExportJson(fakeStore(), { ...DEFAULT_EXPORT_OPTIONS });
  assert.ok(!json.includes("私密正文"));
  assert.ok(!json.includes("daily/secret.md"));
  assert.ok(!json.includes("private/x.md"));
  assert.ok(!json.includes("SUPER-SECRET-TOKEN"));
  const parsed = JSON.parse(json);
  assert.equal(parsed.sanitization.memoText, "removed");
  assert.equal(parsed.sanitization.paths, "removed");
  assert.equal(parsed.sanitization.secrets, "never-exported");
  assert.equal(parsed.memos[0].text, undefined);
});

test("export：勾选后才包含正文与路径", () => {
  const json = buildExportJson(fakeStore(), { format: "json", includeMemoText: true, includeWorkLogText: false, includePaths: true });
  const parsed = JSON.parse(json);
  assert.equal(parsed.memos[0].text, "私密正文");
  assert.equal(parsed.memos[0].sourcePath, "daily/secret.md");
  assert.deepEqual(parsed.workLogs[0].files, ["private/x.md"]);
  assert.ok(!json.includes("SUPER-SECRET-TOKEN"));
});

test("export：CSV 含表头与按日聚合行", () => {
  const csv = buildStatsCsv(fakeStore());
  const lines = csv.split("\n");
  assert.ok(lines[0].startsWith("date,contribution,wordsAdded"));
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith("2026-11-19,6,100"));
});

test("桥接版本与 manifest 一致（不再硬编码旧版本）", () => {
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8")) as { version: string };
  assert.ok(
    BRIDGE_SOURCE.includes(`version: "${manifest.version}"`),
    `桥接源码应含版本 ${manifest.version}`
  );
});

test("resolveBridgePath：库内缺失时自动落盘嵌入式桥接并可握手", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-bridge-"));
  try {
    const fakePlugin = {
      app: {
        vault: {
          configDir: ".obsidian",
          adapter: { getFullPath: (p: string) => path.join(tmp, p) },
        },
      },
    };
    const bridge = resolveBridgePath(fakePlugin as unknown as Parameters<typeof resolveBridgePath>[0]);
    assert.ok(bridge.length > 0, "应返回桥接路径");
    assert.ok(fs.existsSync(bridge), "返回的路径必须真实存在");
    const init = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
    });
    const res = runNodeSync([bridge], {
      input: init + "\n",
      timeout: 15000,
    });
    assert.equal(res.status, 0, `桥接进程应正常退出：${res.stderr}`);
    const reply = JSON.parse(res.stdout.trim().split("\n")[0]);
    assert.equal(reply.result.serverInfo.name, "sediment");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveBridgePath：库内旧版桥接被刷新为嵌入源码（协议升级自愈）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-bridge-stale-"));
  try {
    const fakePlugin = {
      app: {
        vault: {
          configDir: ".obsidian",
          adapter: { getFullPath: (p: string) => path.join(tmp, p) },
        },
      },
    };
    const asPlugin = fakePlugin as unknown as Parameters<typeof resolveBridgePath>[0];
    const vaultBridge = path.join(tmp, ".obsidian", "plugins", "sediment", "mcp-server", "index.mjs");
    fs.mkdirSync(path.dirname(vaultBridge), { recursive: true });
    const stale = '// 旧版桥接：url.searchParams.set("token", TOKEN)\n';
    fs.writeFileSync(vaultBridge, stale, "utf8");
    // 场景 1：无 target，库内已有旧桥接 → 必须刷新而不是原样复用
    const bridge = resolveBridgePath(asPlugin);
    assert.equal(bridge, vaultBridge);
    assert.equal(fs.readFileSync(vaultBridge, "utf8"), BRIDGE_SOURCE, "库内旧桥接应被重写为嵌入源码");
    // 场景 2：客户端配置已引用库内桥接（正斜杠写法）→ 同样刷新
    fs.writeFileSync(vaultBridge, stale, "utf8");
    const cfgPath = path.join(tmp, "client.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ mcpServers: { sediment: { command: "node", args: [vaultBridge.replace(/\\/g, "/")] } } }),
      "utf8"
    );
    const target = { id: "x", name: "X", configPath: cfgPath, rootKey: "mcpServers" as const, envKey: "env" as const };
    const bridge2 = resolveBridgePath(asPlugin, target);
    assert.ok(bridge2.length > 0);
    assert.equal(fs.readFileSync(vaultBridge, "utf8"), BRIDGE_SOURCE, "配置引用的库内旧桥接也应被刷新");
    // 场景 3：配置引用库外路径（用户自有文件）→ 复用且不覆盖
    const external = path.join(tmp, "elsewhere", "index.mjs");
    fs.mkdirSync(path.dirname(external), { recursive: true });
    fs.writeFileSync(external, "// user-managed bridge\n", "utf8");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ mcpServers: { sediment: { command: "node", args: [external] } } }),
      "utf8"
    );
    const bridge3 = resolveBridgePath(asPlugin, target);
    assert.equal(bridge3, external);
    assert.equal(fs.readFileSync(external, "utf8"), "// user-managed bridge\n", "库外用户文件不得被覆盖");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("detectOpenCodeLayout：配置形状优先——有 mcp.servers 判 v2，直挂 type/command 数组条目判 v1，形状明确时不探测版本", () => {
  const detect = layoutFn();
  const noProbe = () => {
    throw new Error("形状明确时不应探测版本");
  };
  assert.equal(detect({ mcp: { servers: {} } }, noProbe), "v2");
  assert.equal(detect({ mcp: { other: { type: "local", command: ["x"] } } }, noProbe), "v1");
  assert.equal(detect({ mcp: { other: { type: "remote", url: "https://x" } } }, noProbe), "v1");
});

test("detectOpenCodeLayout：形状无线索时按探测版本判定（1→v1，2→v2，探测失败默认 v2）；Claude 风格条目不算 v1 形状", () => {
  const detect = layoutFn();
  const claudeStyle = { mcp: { sediment: { command: "node", args: ["x"], environment: {} } } };
  assert.equal(detect(claudeStyle, () => 1), "v1");
  assert.equal(detect(claudeStyle, () => 2), "v2");
  assert.equal(detect(claudeStyle, () => undefined), "v2");
  assert.equal(detect({}, () => 1), "v1");
  assert.equal(detect({}, () => undefined), "v2");
});

test("configureAgent：桥接脚本无法落盘时抛错（F14）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-nobridge-"));
  try {
    const cfgPath = path.join(tmp, "opencode.jsonc");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: {} }), "utf8");
    // adapter 不提供 getFullPath → vaultBridge 为空，且无现有条目 → 桥接解析失败。
    const plugin = {
      app: { vault: { configDir: ".obsidian", adapter: {} } },
      store: { settings: { agentServerPort: 27123, agentServerToken: "t".repeat(32) } },
    } as unknown as Parameters<typeof configureAgent>[0];
    assert.throws(() => configureAgent(plugin, openCodeTarget(cfgPath)), /找不到 mcp-server\/index\.mjs/);
    // 失败不得写出半配置。
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.equal(data.mcp.sediment, undefined);
    assert.equal(data.mcp.servers?.sediment, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：客户端配置不是合法 JSON 时给出可读错误", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-bad-json-"));
  try {
    const cfgPath = path.join(tmp, "opencode.json");
    fs.writeFileSync(cfgPath, '{ "mcp": { "servers": ', "utf8");
    assert.throws(
      () => configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfgPath)),
      (error: unknown) => error instanceof Error && /不是有效 JSON/.test(error.message)
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：OpenCode v2 配置写入 mcp.servers.sediment（type:local + command 数组 + environment）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-v2-"));
  try {
    const cfgPath = path.join(tmp, "opencode.jsonc");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: { servers: {} } }), "utf8");
    configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfgPath));
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const entry = data.mcp.servers.sediment;
    assert.ok(entry, "应写入 mcp.servers.sediment");
    assert.equal(entry.type, "local");
    assert.ok(Array.isArray(entry.command), "command 必须是数组");
    assert.equal(entry.command[0], "node");
    assert.ok(entry.command[1].endsWith("index.mjs"));
    assert.ok(fs.existsSync(entry.command[1]), "桥接路径必须真实存在");
    assert.equal(entry.environment.SEDIMENT_URL, "http://127.0.0.1:27123");
    assert.equal(entry.environment.AGENT_NAME, "opencode");
    assert.equal(data.mcp.sediment, undefined, "不得直挂 mcp.sediment");
    assert.ok(fs.existsSync(cfgPath + ".bak"), "写入前应备份");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：OpenCode v1 配置直挂 mcp.sediment（type:local + command 数组 + enabled）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-v1-"));
  try {
    const cfgPath = path.join(tmp, "opencode.json");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: { other: { type: "local", command: ["x"] } } }), "utf8");
    configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfgPath));
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const entry = data.mcp.sediment;
    assert.ok(entry, "v1 应直挂 mcp.sediment");
    assert.equal(entry.type, "local");
    assert.ok(Array.isArray(entry.command));
    assert.equal(entry.command[0], "node");
    assert.equal(entry.enabled, true);
    assert.equal(data.mcp.servers, undefined, "v1 不得创建 mcp.servers");
    assert.ok(data.mcp.other, "不得动其它服务器条目");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：旧 Claude 风格 mcp.sediment 迁移到 v2 位置并清除旧条目", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-migrate-"));
  try {
    const cfgPath = path.join(tmp, "opencode.jsonc");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ mcp: { sediment: { command: "node", args: ["old.mjs"], environment: {} }, servers: {} } }),
      "utf8"
    );
    configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfgPath));
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.equal(data.mcp.sediment, undefined, "旧位置条目应被清除");
    assert.equal(data.mcp.servers.sediment.type, "local");
    assert.ok(Array.isArray(data.mcp.servers.sediment.command));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：判定 v1 时清除 mcp.servers.sediment 残留，servers 清空后移除该键", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-v1clean-"));
  try {
    const cfgPath = path.join(tmp, "opencode.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ mcp: { other: { type: "local", command: ["x"] }, servers: { sediment: { type: "local", command: ["node", "y"] } } } }),
      "utf8"
    );
    configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfgPath));
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.equal(data.mcp.sediment.type, "local");
    assert.equal(data.mcp.servers, undefined, "清空的 servers 键应移除，避免 v1 误读");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("isAgentConfigured：OpenCode 新旧两个位置都识别为已配置", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-configured-"));
  try {
    const cfgPath = path.join(tmp, "opencode.jsonc");
    const target = openCodeTarget(cfgPath);
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: { servers: { sediment: { type: "local" } } } }), "utf8");
    assert.equal(isAgentConfigured(target), true, "v2 位置应识别");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: { sediment: { type: "local" } } }), "utf8");
    assert.equal(isAgentConfigured(target), true, "v1 位置应识别");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcp: { servers: {} } }), "utf8");
    assert.equal(isAgentConfigured(target), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveBridgePath：从 OpenCode command 数组复用库外桥接路径且不覆盖", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-cmd-"));
  try {
    const external = path.join(tmp, "elsewhere", "index.mjs");
    fs.mkdirSync(path.dirname(external), { recursive: true });
    fs.writeFileSync(external, "// user-managed bridge\n", "utf8");
    const cfgPath = path.join(tmp, "opencode.jsonc");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ mcp: { servers: { sediment: { type: "local", command: ["node", external] } } } }),
      "utf8"
    );
    const bridge = resolveBridgePath(fakeSetupPlugin(tmp), openCodeTarget(cfgPath));
    assert.equal(bridge, external);
    assert.equal(fs.readFileSync(external, "utf8"), "// user-managed bridge\n");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configSnippet：opencode 输出 V2 原生结构（mcp.servers + type:local + command 数组）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-snippet-"));
  try {
    const snippet = JSON.parse(configSnippet(fakeSetupPlugin(tmp), "opencode"));
    const entry = snippet.mcp?.servers?.sediment;
    assert.ok(entry, "snippet 应为 mcp.servers.sediment 结构");
    assert.equal(entry.type, "local");
    assert.ok(Array.isArray(entry.command));
    assert.equal(entry.command[0], "node");
    assert.ok(entry.environment.SEDIMENT_TOKEN);
    assert.equal(snippet.mcp.sediment, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("configureAgent：非 OpenCode 客户端保持 command+args+env 结构不变", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-oc-claude-"));
  try {
    const cfgPath = path.join(tmp, "settings.json");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: {} }), "utf8");
    const target = { id: "qoder", name: "Qoder", configPath: cfgPath, rootKey: "mcpServers" as const, envKey: "env" as const };
    configureAgent(fakeSetupPlugin(tmp), target);
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const entry = data.mcpServers.sediment;
    assert.equal(entry.command, "node");
    assert.ok(Array.isArray(entry.args));
    assert.ok(entry.env.SEDIMENT_TOKEN);
    assert.equal(entry.timeout, 60000);
    assert.equal(entry.type, undefined, "Claude 风格不加 type");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("agentCandidates：Cline 用官方 CLI 与 VS Code globalStorage 路径，移除无效的 ~/.opencode.json，补 Windsurf next", () => {
  const fn = (setupNs as unknown as { agentCandidates?: (home: string, appdata: string) => Array<{ id: string; configPath: string }> }).agentCandidates;
  assert.equal(typeof fn, "function", "setup.ts 应导出 agentCandidates 纯函数");
  const candidates = (fn as NonNullable<typeof fn>)("/home/u", "C:/AppData");
  const byId = Object.fromEntries(candidates.map((c) => [c.id, c.configPath]));
  assert.equal(byId["cline"], "/home/u/.cline/data/settings/cline_mcp_settings.json");
  assert.equal(byId["cline-ide"], "C:/AppData/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json");
  assert.equal(byId["opencode-home"], undefined, "~/.opencode.json 不是任何 OpenCode 版本读取的位置");
  assert.equal(byId["windsurf-next"], "/home/u/.codeium/windsurf-next/mcp_config.json");
  assert.equal(byId["opencode"], "/home/u/.config/opencode/opencode.jsonc");
});

test("configureAgent：Cline 条目不写 timeout（Cline 超时按秒计，60000 会被误读为 60000 秒）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-cline-"));
  try {
    const cfgPath = path.join(tmp, "cline_mcp_settings.json");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: {} }), "utf8");
    const target = { id: "cline", name: "Cline", configPath: cfgPath, rootKey: "mcpServers" as const, envKey: "env" as const };
    configureAgent(fakeSetupPlugin(tmp), target);
    const entry = JSON.parse(fs.readFileSync(cfgPath, "utf8")).mcpServers.sediment;
    assert.equal(entry.command, "node");
    assert.ok(Array.isArray(entry.args));
    assert.equal(entry.timeout, undefined, "Cline 不写 timeout");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Store.load：缺失字段补默认值并规范化历史数据", async () => {
  const loadedData = {
    version: 1,
    days: {
      "2026-11-20": {
        wordsAdded: -50,
        wordsRemoved: -3,
        edits: -2,
        notesCreated: -1,
        tasksCompleted: -4,
        focusMinutes: -25,
        hourlyWords: [12, null, "5"],
        capturedWords: -10,
        aiWordsAdded: -20,
        folderWords: null,
        activeMinutes: -8,
      },
    },
  };
  const fakePlugin = {
    loadData: async () => loadedData,
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(fakePlugin);

  await store.load();

  assert.equal(store.data.version, 1);
  assert.ok(Array.isArray(store.data.memos));
  assert.ok(Array.isArray(store.data.workLogs));
  assert.ok(Array.isArray(store.data.snapshots));
  assert.deepEqual(store.data.settings.language, DEFAULT_SETTINGS.language);
  const normalized = store.getDay("2026-11-20");
  assert.equal(normalized.wordsAdded, 0);
  assert.equal(normalized.wordsRemoved, 0);
  assert.equal(normalized.edits, 0);
  assert.equal(normalized.notesCreated, 0);
  assert.equal(normalized.tasksCompleted, 0);
  assert.equal(normalized.focusMinutes, 0);
  assert.equal(normalized.hourlyWords.length, 24);
  assert.equal(normalized.hourlyWords[0], 12);
  assert.equal(normalized.hourlyWords[1], 0);
  assert.equal(normalized.hourlyWords[2], 5);
  assert.deepEqual(normalized.folderWords, {});
  assert.equal(normalized.activeMinutes, 0);
  assert.equal(normalized.capturedWords, 0);
  assert.equal(normalized.aiWordsAdded, 0);
});

test("safeAgentPath：符号链接指向库外被拒绝（3.6）", () => {
  const adapter = { getFullPath: (p: string) => (p ? `V:/vault/${p}` : "V:/vault") };
  // 注入 resolveReal：link.md 解析到库外路径，normal.md 留在库内。
  const resolveReal = (p: string): string => {
    if (p.endsWith("link.md")) return "V:/outside/secret.md";
    return p;
  };
  assert.doesNotThrow(() => assertNoExternalSymlink(adapter, "normal.md", resolveReal));
  assert.throws(
    () => assertNoExternalSymlink(adapter, "link.md", resolveReal),
    (e: unknown) => e instanceof Error && e.message.includes("库外")
  );
  // 无 getFullPath 的 adapter：跳过（交给 Obsidian 边界）。
  assert.doesNotThrow(() => assertNoExternalSymlink({}, "link.md", resolveReal));
  // 新建文件本身不存在，但父目录软链到库外：检查最近的已存在祖先。
  const realForAncestor = (p: string): string => {
    if (p === "V:/vault/linked") return "V:/outside";
    if (p === "V:/vault/linked/new.md") throw new Error("ENOENT");
    return p;
  };
  assert.throws(
    () => assertNoExternalSymlink(adapter, "linked/new.md", realForAncestor, (p) => p === "V:/vault/linked"),
    (e: unknown) => e instanceof Error && e.message.includes("库外")
  );
});

test("config-formats：removeTomlServer/removeYamlServer 精确移除目标段（F2）", () => {
  const toml = `[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.sediment]\ncommand = "node"\nargs = ["a"]\n\n[other]\nx = 1`;
  const tomlOut = removeTomlServer(toml, "sediment");
  assert.doesNotMatch(tomlOut, /mcp_servers\.sediment/);
  assert.match(tomlOut, /mcp_servers\.other/);
  assert.match(tomlOut, /\[other\]/);

  const yaml = `mcp_servers:\n  other:\n    command: x\n  sediment:\n    command: node\n    args:\n      - a\n  last:\n    command: y`;
  const yamlOut = removeYamlServer(yaml, "sediment");
  assert.doesNotMatch(yamlOut, /sediment/);
  assert.match(yamlOut, /other:/);
  assert.match(yamlOut, /last:/);

  // 相似前缀 id 不误删。
  const yaml2 = `mcp_servers:\n  sediment-pro:\n    command: x\n  sediment:\n    command: y`;
  const yamlOut2 = removeYamlServer(yaml2, "sediment");
  assert.match(yamlOut2, /sediment-pro/);
  assert.doesNotMatch(yamlOut2, /^  sediment:$/m);
});

test("config-formats：removeYamlServer 只删 mcp_servers 段内条目，id 按字面量匹配（F2）", () => {
  const yaml = "tools:\n  sediment:\n    value: 1\nmcp_servers:\n  sediment:\n    command: node\n  keep:\n    command: y\n";
  const out = removeYamlServer(yaml, "sediment");
  assert.match(out, /tools:\n  sediment:/, "其他段的同名键不得误删");
  assert.doesNotMatch(out, /mcp_servers:\n  sediment:/);
  assert.match(out, /keep:/);

  const dotted = "mcp_servers:\n  sed.ment:\n    command: x\n  sedXment:\n    command: y\n";
  const out2 = removeYamlServer(dotted, "sed.ment");
  assert.doesNotMatch(out2, /sed\.ment/);
  assert.match(out2, /sedXment/, "id 中的 . 不得当通配符");
  assert.equal(hasYamlServer(dotted, "sed.ment"), true);
  assert.equal(hasYamlServer("  sedXment:\n", "sed.ment"), false);
});

test("config-formats：upsertYamlServer 结束缩进的 mcp_servers 段，不吞掉兄弟键", () => {
  const entry = { command: "node", args: ["a"], env: { SEDIMENT_TOKEN: "t" } };
  const nested = "settings:\n  mcp_servers:\n    other:\n      command: x\n  keep: 1\n";
  const out = upsertYamlServer(nested, "sediment", entry);
  const lines = out.split("\n");
  const sedimentIdx = lines.indexOf("    sediment:");
  const keepIdx = lines.indexOf("  keep: 1");
  assert.ok(sedimentIdx >= 0, "条目应写入 mcp_servers 段内");
  assert.ok(keepIdx >= 0, "mcp_servers 的兄弟键必须保留");
  assert.ok(sedimentIdx < keepIdx, "新条目必须落在兄弟键之前，而不是追加到文件末尾");

  // 顶层 mcp_servers 仍能正确结束（回归）。
  const top = "mcp_servers:\n  sediment:\n    command: old\nkeep: 1\n";
  const topOut = upsertYamlServer(top, "sediment", entry);
  assert.match(topOut, /^keep: 1$/m);
  assert.match(topOut, /^  sediment:$/m);
  assert.doesNotMatch(topOut, /command: old/, "旧条目应被替换");
});

test("log-error：诊断通道自身抛错不得冒泡到调用方", () => {
  const original = console.error;
  console.error = () => {};
  try {
    const sink = {
      logDiagnostic: () => {
        throw new Error("sink boom");
      },
    };
    assert.doesNotThrow(() => logError(sink, "测试作用域", new Error("原始错误")));
    assert.doesNotThrow(() => logError(null, "测试作用域", new Error("原始错误")));
  } finally {
    console.error = original;
  }
});

test("exportData：同名文件冲突时递增 -2/-3 不覆盖（F11）", async () => {
  const existing = new Set<string>();
  const created: string[] = [];
  const vault = {
    getAbstractFileByPath: (p: string) => (existing.has(p) ? { path: p } : null),
    createFolder: async () => {},
    create: async (p: string, _c: string) => { created.push(p); existing.add(p); },
  } as never;
  const store = fakeStore();
  const p1 = await exportData(store, vault, { ...DEFAULT_EXPORT_OPTIONS, audit: false });
  existing.add(p1);
  const p2 = await exportData(store, vault, { ...DEFAULT_EXPORT_OPTIONS, audit: false });
  assert.match(p2, /-2\.json$/);
  existing.add(p2);
  const p3 = await exportData(store, vault, { ...DEFAULT_EXPORT_OPTIONS, audit: false });
  assert.match(p3, /-3\.json$/);
});

test("api-helpers：findSection 按标题层级与 index 定位段（F6）", () => {
  const text = "# 标题\n\n## A\naaa\n\n## B\nbbb\n\n# 结尾\nend";
  const a = findSection(text, "## A", 0);
  assert.ok(a);
  assert.equal(a!.lines.slice(a!.start, a!.end).join(" ").trim(), "aaa");
  const b = findSection(text, "## B", 0);
  assert.ok(b);
  assert.match(b!.lines.slice(b!.start, b!.end).join(" "), /bbb/);
  assert.equal(findSection(text, "## A", 1), null, "只有一个 A，index=1 越界");
  assert.ok(findSection(text, "A", 0), "不带 # 的标题名也能匹配");
});

test("api-helpers：applyFrontmatterUpdate 数组/标量/新建（F6）", () => {
  const withFm = "---\ntitle: old\ntags:\n  - a\n---\n正文";
  const updated = applyFrontmatterUpdate(withFm, { title: "new", tags: ["x", "y"] });
  assert.match(updated, /title: "new"/);
  assert.match(updated, /tags:\n  - "x"\n  - "y"/);
  assert.match(updated, /正文/);
  const emptyArr = applyFrontmatterUpdate(withFm, { tags: [] });
  assert.match(emptyArr, /tags: \[\]/);
  const noFm = applyFrontmatterUpdate("正文内容", { status: "draft" });
  assert.match(noFm, /^---\nstatus: "draft"\n---\n/);
  assert.throws(() => applyFrontmatterUpdate("---\ntitle: x\n正文", { a: 1 }), /未闭合/);
});

test("api-helpers：applyFrontmatterUpdate 跳过 undefined，不写出非法 frontmatter（F6）", () => {
  const text = "---\ntitle: old\ntags:\n  - a\n---\n正文";
  const updated = applyFrontmatterUpdate(text, {
    title: undefined,
    tags: undefined,
    extra: undefined,
    status: "draft",
  });
  assert.match(updated, /title: old/, "undefined 不得覆盖既有值");
  assert.match(updated, /tags:\n  - a/);
  assert.doesNotMatch(updated, /undefined/);
  assert.match(updated, /status: "draft"/);
});

test("audit：restoreBackup 成功恢复内容；快照缺失不得清空笔记（F1）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-audit-"));
  try {
    const backupDir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, "1700000000000-notes_a.md"), "原始内容", "utf8");
    let written = "初始";
    const vault = {
      configDir: ".obsidian",
      adapter: { getFullPath: (rel: string) => path.join(tmp, rel) },
      read: async () => "当前内容",
      process: async (_f: { path: string }, cb: (data: string) => string) => { written = cb("当前内容"); },
    } as never;
    const plugin = {
      app: { vault },
      store: { recordWriteDecision() {} },
      agentApi: { backupNote: () => "rollback-1" },
    } as never;

    const file = new (TFile as unknown as new (path: string) => TFile)("notes/a.md");
    await restoreBackup(plugin, file, "1700000000000-notes_a.md");
    assert.equal(written, "原始内容");

    // 快照不存在（已被清理）→ 抛错，笔记内容不变。
    const before = written;
    await assert.rejects(() => restoreBackup(plugin, file, "nonexistent-snap"));
    assert.equal(written, before);

    // 快照被截断为空文件 → 按损坏中止，绝不清空笔记。
    fs.writeFileSync(path.join(backupDir, "1700000000001-notes_a.md"), "", "utf8");
    await assert.rejects(() => restoreBackup(plugin, file, "1700000000001-notes_a.md"), /内容为空或已损坏/);
    assert.equal(written, before);

    // 回退副本创建失败（backupNote 返回空串）→ 中止恢复，当前笔记不变。
    const noRollback = {
      app: { vault },
      store: { recordWriteDecision() {} },
      agentApi: { backupNote: () => "" },
    } as never;
    await assert.rejects(
      () => restoreBackup(noRollback, file, "1700000000000-notes_a.md"),
      /回退前快照创建失败/
    );
    assert.equal(written, before);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("audit：已知空内容快照可恢复为空；未登记的空文件仍按损坏中止", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-audit-empty-"));
  try {
    const backupDir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, "known-empty"), "", "utf8");
    fs.writeFileSync(path.join(backupDir, "unmarked-empty"), "", "utf8");
    let written = "当前内容";
    const vault = {
      configDir: ".obsidian",
      adapter: { getFullPath: (rel: string) => path.join(tmp, rel) },
      read: async () => "当前内容",
      process: async (_f: unknown, cb: (data: string) => string) => { written = cb("当前内容"); },
    } as never;
    const data = { snapshots: [] as Array<Record<string, unknown>> };
    const plugin = {
      app: { vault },
      store: { recordWriteDecision() {}, data },
      agentApi: { backupNote: () => "rollback-empty" },
    } as never;
    const file = new (TFile as unknown as new (path: string) => TFile)("notes/empty.md");

    // 没有任何索引标记的空文件仍视为被截断，拒绝恢复（不用空内容清空笔记）。
    await assert.rejects(() => restoreBackup(plugin, file, "unmarked-empty"), /内容为空或已损坏/);
    assert.equal(written, "当前内容");

    // 创建时就登记为空的快照：允许恢复为空（回退副本正是这种场景）。
    data.snapshots.push({
      id: "known-empty", path: "notes/empty.md", time: new Date().toISOString(),
      tool: "", agent: "user", empty: true,
    });
    await restoreBackup(plugin, file, "known-empty");
    assert.equal(written, "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("audit：backupNote 对空内容记录 empty 标记，回退副本可再恢复", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-audit-backup-note-"));
  try {
    const backupDir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    const ctx = fakeConfirmPlugin({ enableAuditSnapshot: true });
    (ctx.plugin.app.vault as unknown as { adapter: unknown }).adapter = {
      getFullPath: (rel: string) => path.join(tmp, rel),
    };
    const id = ctx.api.backupNote("notes/empty.md", "");
    assert.ok(id, "空内容也要落一份可用于回退的快照");
    assert.equal(ctx.store.data.snapshots.find((snapshot) => snapshot.id === id)?.empty, true);
    assert.deepEqual(readBackupResult(ctx.plugin as never, id), { ok: true, content: "" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Store.markPendingWritesChanged：外部改动使挂起项失效（F5）", async () => {
  const file = new (TFile as unknown as new (path: string) => TFile)("notes/a.md");
  const currentContent = "外部改过的内容";
  const hashOf = (s: string) => contentHash(s);
  const plugin = {
    loadData: async () => ({ version: 1, settings: DEFAULT_SETTINGS }),
    saveData: async () => {},
    app: {
      vault: {
        getAbstractFileByPath: (p: string) => (p === "notes/a.md" ? file : null),
        read: async () => currentContent,
      },
    },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  store.data.pendingWrites = [
    { id: "p1", time: "t", tool: "write_note", agent: "a", path: "notes/a.md", request: { kind: "write_note", args: {} }, before: "旧内容", beforeHash: hashOf("旧内容"), after: "" },
    { id: "p2", time: "t", tool: "write_note", agent: "a", path: "other.md", request: { kind: "write_note", args: {} }, before: "旧", after: "" },
  ];
  const savedWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { setTimeout: () => 0, clearTimeout: () => {} };
  let marked = 0;
  try {
    marked = await store.markPendingWritesChanged(["notes/a.md"]);
  } finally {
    (globalThis as { window?: unknown }).window = savedWindow;
  }
  assert.equal(marked, 1);
  assert.equal(store.data.pendingWrites[0].stale, true, "内容被外部改动 → stale");
  assert.equal(store.data.pendingWrites[1].stale, undefined, "非目标路径不受影响");
});

test("Store.rebasePendingAfterApprove：同源 patch 采纳一条后其余基线推进，不再误标 stale", async () => {
  const file = new (TFile as unknown as new (path: string) => TFile)("notes/a.md");
  const newContent = "已采纳第一条后的新内容";
  const newHash = contentHash(newContent);
  const vault = {
    getAbstractFileByPath: (p: string) => (p === "notes/a.md" ? file : null),
    read: async () => newContent,
  };
  const plugin = {
    loadData: async () => ({ version: 1, settings: DEFAULT_SETTINGS }),
    saveData: async () => {},
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  const oldHash = contentHash("最初原文");
  const same = (id: string) => ({
    id, time: "t", tool: "patch_note", agent: "a", path: "notes/a.md",
    request: { kind: "patch_note", args: { input: {} } }, before: "最初原文",
    beforeHash: oldHash, after: "", 
  });
  const other = {
    id: "other", time: "t", tool: "patch_note", agent: "a", path: "notes/b.md",
    request: { kind: "patch_note", args: { input: {} } }, before: "最初原文",
    beforeHash: oldHash, after: "",
  };
  const staleOne = { ...same("stale"), stale: true };
  store.data.pendingWrites = [same("p1"), same("p2"), other, staleOne];
  const savedWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
    const n = await store.rebasePendingAfterApprove("notes/a.md", oldHash, (current) => `${current}\n+新补丁`);
    assert.equal(n, 2, "只 rebase 同 path 同源且未 stale 的两条");
    assert.equal(store.data.pendingWrites[0].beforeHash, newHash);
    assert.equal(store.data.pendingWrites[1].beforeHash, newHash);
    assert.equal(store.data.pendingWrites[0].before, newContent);
    assert.equal(store.data.pendingWrites[0].after, `${newContent}\n+新补丁`, "after 预览基于当前内容重算");
    assert.equal(store.data.pendingWrites[2].beforeHash, oldHash, "其它 path 不受影响");
    assert.equal(store.data.pendingWrites[3].beforeHash, oldHash, "已 stale 的不复活");
  } finally {
    (globalThis as { window?: unknown }).window = savedWindow;
  }
});

test("Store.revalidatePendingStale：误标 stale 的待审项可就地恢复（重启索引未就绪）", async () => {
  const file = new (TFile as unknown as new (path: string) => TFile)("notes/a.md");
  const content = "未变更的原文";
  const vault = {
    getAbstractFileByPath: (p: string) => (p === "notes/a.md" ? file : null),
    read: async () => content,
  };
  const plugin = {
    loadData: async () => ({ version: 1, settings: DEFAULT_SETTINGS }),
    saveData: async () => {},
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  const record = {
    id: "p1", time: "t", tool: "patch_note", agent: "a", path: "notes/a.md",
    request: { kind: "patch_note", args: {} }, before: content,
    beforeHash: contentHash(content), after: "采纳后的内容", stale: true,
  };
  store.data.pendingWrites = [record];
  const savedWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
    assert.equal(await store.revalidatePendingStale("p1"), true, "目标仍在且内容未变 → 恢复待审");
    assert.equal(record.stale, false);

    record.stale = true;
    (vault as { read: unknown }).read = async () => "被改过的内容";
    assert.equal(await store.revalidatePendingStale("p1"), false, "内容已变 → 保持失效");
    assert.equal(record.stale, true);

    (vault as { read: unknown }).read = async () => content;
    (vault as { getAbstractFileByPath: unknown }).getAbstractFileByPath = () => null;
    assert.equal(await store.revalidatePendingStale("p1"), false, "目标不存在 → 保持失效");
    assert.equal(record.stale, true);
  } finally {
    (globalThis as { window?: unknown }).window = savedWindow;
  }
});

test("Store.addPendingWrite/removePendingWrite：待审队列变化触发软刷新（confirm 无文件事件）", async () => {
  const refreshes: boolean[] = [];
  const plugin = {
    loadData: async () => ({ version: 1, settings: DEFAULT_SETTINGS }),
    saveData: async () => {},
    refreshViews: (soft?: boolean) => { refreshes.push(soft === true); },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  const savedWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
    const record = {
      id: "p1", time: "t", tool: "add_knowledge", agent: "opencode", path: "knowledge/a.md",
      request: { kind: "add_knowledge", args: {} }, before: "", expectAbsent: true, after: "新内容",
    };
    store.addPendingWrite(record);
    assert.equal(refreshes.length, 1, "新增待审 → 刷新");
    assert.equal(refreshes[0], true, "必须走软刷新，不打断输入");
    assert.equal(store.removePendingWrite("p1"), record, "移除返回原记录");
    assert.equal(refreshes.length, 2, "移除待审 → 刷新");
    assert.equal(store.removePendingWrite("not-exist"), undefined);
    assert.equal(refreshes.length, 2, "无变化不刷新");
  } finally {
    (globalThis as { window?: unknown }).window = savedWindow;
  }
});

test("agents-guide：内嵌规则与 examples/AGENTS.md 正文一致", () => {
  const template = fs.readFileSync(path.join(process.cwd(), "examples", "AGENTS.md"), "utf8");
  const a = stripHtmlComment(AGENTS_GUIDE);
  const b = stripHtmlComment(template);
  if (a !== b) {
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i += 1;
    console.error(`AGENTS diff at ${i}: embedded[${i}]=${JSON.stringify(a.slice(i, i + 40))} template[${i}]=${JSON.stringify(b.slice(i, i + 40))}`);
  }
  assert.equal(a, b);
});

test("agents-guide：一键安装/更新 AGENTS.md（C4）", async () => {
  const files = new Map<string, string>();
  const vault = {
    // 真实 vault 返回 TFile 实例；用桩 TFile 才走得到读/写分支。
    getAbstractFileByPath: (p: string) => (files.has(p) ? new (TFile as unknown as new (path: string) => TFile)(p) : null),
    create: async (p: string, content: string) => { files.set(p, content); },
    read: async (f: { path: string }) => files.get(f.path) ?? "",
    modify: async (f: { path: string }, content: string) => { files.set(f.path, content); },
  } as never;
  assert.equal((await installAgentsGuide(vault)).status, "created");
  assert.equal(files.get("AGENTS.md"), AGENTS_GUIDE);
  // 已存在且未指定 overwrite → 跳过。
  files.set("AGENTS.md", "自定义规则");
  assert.equal((await installAgentsGuide(vault)).status, "skipped");
  assert.equal(files.get("AGENTS.md"), "自定义规则");
  // overwrite=true → 更新并写带时间戳的备份，返回实际备份路径。
  const updated = await installAgentsGuide(vault, true);
  assert.equal(updated.status, "updated");
  assert.match(updated.backupPath ?? "", /^AGENTS\.md\.\d{8}-\d{6}\.bak$/);
  assert.equal(files.get("AGENTS.md"), AGENTS_GUIDE);
  assert.equal(files.get(updated.backupPath ?? ""), "自定义规则");
});

test("agents-guide：库根 AGENTS.md 是文件夹时给出明确错误而不是 TypeError", async () => {
  const vault = {
    getAbstractFileByPath: (p: string) => (p === "AGENTS.md" ? { path: p, children: [] } : null),
    create: async () => {},
    read: async () => "",
    modify: async () => {},
  } as never;
  await assert.rejects(
    () => installAgentsGuide(vault, true),
    (error: unknown) => error instanceof Error && /文件夹/.test(error.message)
  );
});

test("audit：非法快照名拒绝路径穿越（A4）", async () => {
  const vault = {
    configDir: ".obsidian",
    adapter: { getFullPath: (p: string) => `ROOT/${p}` },
    process: async (_f: unknown, cb: (data: string) => string) => cb("不应被调用"),
  };
  const plugin = { app: { vault } } as never;
  // readBackup 对非法名直接返回空串，不触盘。
  assert.equal(readBackup(plugin, "../../etc/passwd"), "");
  assert.equal(readBackup(plugin, "a/b.md"), "");
  // restoreBackup 对非法名抛错，且不会调用 vault.process。
  let processed = false;
  (vault as { process: unknown }).process = async () => { processed = true; };
  await assert.rejects(() => restoreBackup(plugin, new (TFile as unknown as new (path: string) => TFile)("x.md"), "../evil"));
  assert.equal(processed, false);
});

test("audit：中文/空格路径的快照可正常读取与恢复（差异对比不空白）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-audit-unicode-"));
  try {
    const backupDir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    const name = "1795507478831-Sediment_knowledge_项目_fundopermng_2026-11-24-管理费月报暂停报送功能系分.md";
    const original = "第 1 行\n第 2 行\n";
    fs.writeFileSync(path.join(backupDir, name), original, "utf8");
    let written = "未写入";
    const vault = {
      configDir: ".obsidian",
      adapter: { getFullPath: (rel: string) => path.join(tmp, rel) },
      read: async () => "当前内容",
      process: async (_f: unknown, cb: (data: string) => string) => { written = cb("当前内容"); },
    } as never;
    const plugin = {
      app: { vault },
      store: { recordWriteDecision() {} },
      agentApi: { backupNote: () => "rollback-1" },
    } as never;

    // 差异对比：必须读到原文，而不是被白名单挡掉返回空串。
    assert.equal(readBackup(plugin, name), original);
    // 恢复：同样不能因文件名含中文而抛「非法快照文件名」，也不能把笔记清空。
    await restoreBackup(plugin, new (TFile as unknown as new (path: string) => TFile)("x.md"), name);
    assert.equal(written, original);
    // 带空格的合法名同样放行。
    const spaced = "1795507478832-notes_CR Agent 产品调研.md";
    fs.writeFileSync(path.join(backupDir, spaced), "空格快照", "utf8");
    assert.equal(readBackup(plugin, spaced), "空格快照");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Store.load：数组中畸形元素被过滤，不污染下游（A6）", async () => {
  const plugin = {
    loadData: async () => ({
      version: 1,
      memos: [{ id: "m1", date: "2026-11-20", time: "10:00", text: "正常", tags: [], converted: false }, {}, null],
      snapshots: [{ id: "s1", path: "a.md", time: "t" }, { id: "bad" }],
      toolCalls: [{ time: "t", tool: "GET /x", agent: "a", path: "a.md" }, {}],
      workLogs: [{ id: "w1", date: "2026-11-20", time: "10:00", agent: "a", task: "t" }, 42],
      diagnostics: [{ time: "t", category: "security", message: "m" }, {}],
    }),
    saveData: async () => {},
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();

  assert.equal(store.data.memos.length, 1);
  assert.equal(store.data.memos[0].text, "正常");
  assert.equal(store.data.snapshots.length, 1);
  assert.equal(store.data.toolCalls.length, 1);
  assert.equal(store.data.workLogs.length, 1);
  // 原始诊断 + 一条「加载时丢弃了格式异常的审计记录」汇总诊断。
  assert.equal(store.data.diagnostics.filter((d) => d.message === "m").length, 1);
  assert.ok(store.data.diagnostics.some((d) => d.message === "加载时丢弃了格式异常的审计记录"));
});

test("Store.logDiagnostic：令牌不落明文诊断与工具路径（A5）", () => {
  const token = "supersecret-token-123";
  const plugin = {
    loadData: async () => ({ version: 1, settings: { ...DEFAULT_SETTINGS, diagnosticsEnabled: true, agentServerToken: token } }),
    saveData: async () => {},
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  // 直接设置内存数据（跳过 load 的异步）以聚焦脱敏逻辑。
  store.data = { ...store.data, settings: { ...DEFAULT_SETTINGS, diagnosticsEnabled: true, agentServerToken: token } };

  store.logDiagnostic("security", `尝试令牌 ${token} 访问`, `detail ${token}`, false);
  assert.ok(!JSON.stringify(store.data.diagnostics).includes(token));
  assert.match(store.data.diagnostics[0].message, /\[REDACTED\]/);

  // logToolCall 会触发 scheduleSave（依赖 window），本测试只关心路径脱敏，临时提供桩。
  const savedWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  try {
    store.logToolCall({ time: new Date().toISOString(), tool: "GET /x", agent: "a", path: `notes/${token}.md` }, false);
  } finally {
    (globalThis as { window?: unknown }).window = savedWindow;
  }
  assert.ok(!JSON.stringify(store.data.toolCalls).includes(token));
});

test("Store.load：未知版本暂停写入并保留警告", async () => {
  let saveCalls = 0;
  const fakePlugin = {
    loadData: async () => ({ version: 99, days: { "2026-11-20": day({ wordsAdded: 100 }) } }),
    saveData: async () => { saveCalls += 1; },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(fakePlugin);

  await store.load();
  await store.save();

  assert.match(store.migrationWarning ?? "", /不支持的数据版本 99/);
  assert.equal(saveCalls, 0);
  assert.equal(store.getDay("2026-11-20").wordsAdded, 100);
});

test("Store.load：缺少版本或格式异常暂停写入", async () => {
  for (const raw of ["broken", []]) {
    let saveCalls = 0;
    const fakePlugin = {
      loadData: async () => raw,
      saveData: async () => { saveCalls += 1; },
    } as unknown as ConstructorParameters<typeof Store>[0];
    const store = new Store(fakePlugin);

    await store.load();
    await store.save();

    assert.ok(store.migrationWarning);
    assert.equal(saveCalls, 0);
  }
});

test("Store.load：结构性损坏保留恢复副本并阻塞写入", async () => {
  const raw = { version: 1, days: [], memos: "not-an-array", workLogs: [{ id: "x" }] };
  const { vault, written } = fakeVault();
  const { plugin, saved } = fakePluginWith(vault, raw);
  const store = new Store(plugin);

  await store.load();
  await store.save();

  assert.match(store.migrationWarning ?? "", /数据结构损坏/);
  assert.match(store.migrationWarning ?? "", /days/);
  assert.match(store.migrationWarning ?? "", /memos/);
  assert.equal(store.isPersistenceBlocked, true);
  assert.equal(saved.length, 0);
  // 恢复副本落在插件 recovery 目录，内容保留原始数据。
  assert.ok(store.recoveryCopyPath?.startsWith(".obsidian/plugins/sediment/recovery/data-"));
  const copy = written.find(([p]) => p === store.recoveryCopyPath);
  assert.ok(copy);
  assert.deepEqual(JSON.parse(copy[1]), raw);
  // 损坏字段不再静默重置：内存态仍可供只读展示。
  assert.deepEqual(store.data.days, {});
  assert.deepEqual(store.data.memos, []);
});

test("corruptFields：writeDecisions 类型损坏必须被识别", () => {
  assert.deepEqual(corruptFields({ writeDecisions: "x" as never }), ["writeDecisions"]);
});

test("Store.load：writeDecisions 损坏同样阻塞写入并保留恢复副本", async () => {
  const raw = { version: 1, writeDecisions: "x" };
  const { vault, written } = fakeVault();
  const { plugin, saved } = fakePluginWith(vault, raw);
  const store = new Store(plugin);

  await store.load();
  await store.save();

  assert.match(store.migrationWarning ?? "", /数据结构损坏/);
  assert.match(store.migrationWarning ?? "", /writeDecisions/);
  assert.equal(store.isPersistenceBlocked, true);
  assert.equal(saved.length, 0);
  const copy = written.find(([p]) => p === store.recoveryCopyPath);
  assert.ok(copy);
  assert.deepEqual(JSON.parse(copy[1]), raw);
});

test("Store.load：pendingWrites 损坏同样阻塞写入并保留恢复副本", async () => {
  const raw = { version: 1, pendingWrites: "x" };
  const { vault, written } = fakeVault();
  const { plugin, saved } = fakePluginWith(vault, raw);
  const store = new Store(plugin);

  await store.load();
  await store.save();

  assert.match(store.migrationWarning ?? "", /数据结构损坏/);
  assert.match(store.migrationWarning ?? "", /pendingWrites/);
  assert.equal(store.isPersistenceBlocked, true);
  assert.equal(saved.length, 0);
  assert.ok(store.recoveryCopyPath?.startsWith(".obsidian/plugins/sediment/recovery/data-"));
  const copy = written.find(([p]) => p === store.recoveryCopyPath);
  assert.ok(copy);
  assert.deepEqual(JSON.parse(copy[1]), raw);
});

test("Store.load：旧调用补写变更审查键，同毫秒同路径各用独立键", async () => {
  const time = "2026-12-04T10:00:00.000Z";
  const call = { time, tool: "POST note", agent: "a", path: "n.md" };
  const raw = {
    version: 1,
    toolCalls: [{ ...call }, { ...call }],
    reviewedChanges: { [`${time}|n.md`]: { decision: "kept", time } },
  };
  const { vault } = fakeVault();
  const { plugin } = fakePluginWith(vault, raw);
  const store = new Store(plugin);

  await store.load();

  assert.equal(store.data.toolCalls[0].reviewKey, `${time}|n.md`, "最新调用保留原键，已审查记录继续命中");
  assert.equal(store.data.toolCalls[1].reviewKey, `${time}#2|n.md`, "更早的同毫秒调用使用撞键序号");
  assert.ok(store.data.reviewedChanges[`${time}|n.md`], "旧审查记录不改写，仍按新→旧顺序对应最新调用");
  assert.equal(migrateReviewKeys(store.data), 0, "迁移幂等");
});

test("Store.load：无版本号且形状符合 v1 时自动迁移写回", async () => {
  const raw = { days: { "2026-11-20": { wordsAdded: 100 } }, memos: [] };
  const { vault } = fakeVault();
  const { plugin, saved } = fakePluginWith(vault, raw);
  const store = new Store(plugin);

  await store.load();

  assert.equal(store.migrationWarning, null);
  assert.equal(store.isPersistenceBlocked, false);
  assert.equal(saved.length, 1);
  assert.equal((saved[0] as { version: number }).version, 1);
  assert.equal(store.data.version, 1);
  assert.equal(store.getDay("2026-11-20").wordsAdded, 100);
  await store.save();
  assert.equal(saved.length, 2);
});

test("Store.load：版本号写回失败时阻塞写入并保留恢复副本", async () => {
  const raw = { days: {}, memos: [] };
  const { vault, written } = fakeVault();
  const plugin = {
    loadData: async () => raw,
    saveData: async () => { throw new Error("disk full"); },
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);

  await store.load();
  await store.save();

  assert.equal(store.isPersistenceBlocked, true);
  assert.match(store.migrationWarning ?? "", /迁移失败/);
  assert.ok(written.some(([p]) => p.startsWith(".obsidian/plugins/sediment/recovery/")));
});

test("Store.backupData：显式快照与实时数据解耦（3.8）", async () => {
  const { vault, written } = fakeVault([]);
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();
  store.data.settings.backupFolder = "backups";
  store.data.settings.backupKeep = 3;
  // 传入一个与 store.data 不同的快照（标记字段）。
  const snapshot = { ...store.data, version: 999 as number } as typeof store.data;
  const count = await store.backupData(true, snapshot);
  assert.equal(count, 1);
  const content = JSON.parse(written[0][1]);
  assert.equal(content.version, 999, "备份应写入传入的快照而非实时 this.data");
  assert.equal(store.data.version, 1, "实时数据不被快照污染");
});

test("Store.backupData：库根目录只备份不清理", async () => {
  const { vault, written, trashed } = fakeVault([
    { path: "data-user-notes.json", mtime: 1 },
    { path: "data-2020-01-01-0000.json", mtime: 2 },
  ]);
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();
  store.data.settings.backupFolder = "";
  store.data.settings.backupKeep = 1;

  const count = await store.backupData(true);

  assert.equal(count, 1);
  assert.equal(written.length, 1);
  assert.match(written[0][0], /^data-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}-[a-z0-9]+\.json$/);
  assert.equal(trashed.length, 0);
});

test("Store.backupData：正常目录按保留份数清理，不误删目录外文件", async () => {
  const { vault, trashed } = fakeVault([
    { path: "Sediment/backups/data-2026-11-18-080000-123-abcd.json", mtime: 1 },
    { path: "Sediment/backups/data-2026-11-19-080000-123-abcd.json", mtime: 2 },
    { path: "Sediment/backups/data-2026-11-20-080000-123-abcd.json", mtime: 3 },
    { path: "data-root.json", mtime: 0 },
    { path: "Sediment/backups/sub/data-nested.json", mtime: 0 },
  ]);
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();
  store.data.settings.backupKeep = 2;

  const count = await store.backupData(true);

  assert.equal(count, 1);
  // 新备份不在 getFiles 列表里，列表中最旧的一份被清理。
  assert.deepEqual(trashed, ["Sediment/backups/data-2026-11-18-080000-123-abcd.json"]);
});

test("Store.backupData：写入失败抛错且不占用节流窗口", async () => {
  const { vault } = fakeVault();
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();
  const originalWrite = vault.adapter.write;
  vault.adapter.write = async () => { throw new Error("permission denied"); };

  await assert.rejects(() => store.backupData(true), /permission denied/);

  vault.adapter.write = originalWrite;
  // 失败未更新 lastBackupAt：不带 force 也能立即重试成功。
  assert.equal(await store.backupData(), 1);
});

test("Store.save：保存失败弹 Notice 并记录错误，不向调用方抛错", async () => {
  const { vault } = fakeVault();
  const plugin = {
    loadData: async () => null,
    saveData: async () => { throw new Error("disk full"); },
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  const messages = (Notice as unknown as { messages: string[] }).messages;
  messages.length = 0;
  const originalError = console.error;
  let logged = 0;
  console.error = () => { logged += 1; };
  try {
    await store.save();
  } finally {
    console.error = originalError;
  }
  assert.ok(logged > 0);
  assert.ok(messages.some((m) => m.includes("数据保存失败")));
});

test("Store.save：写失败退避重试，并发保存串行化不重叠", async () => {
  const { vault } = fakeVault();
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const plugin = {
    loadData: async () => ({ version: 1 }),
    saveData: async () => {
      calls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (calls <= 2) throw new Error("transient");
    },
    app: { vault },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store = new Store(plugin);
  await store.load();
  await Promise.all([store.save(), store.save()]);
  assert.equal(maxInFlight, 1, "两次保存必须串行");
  assert.equal(calls, 4, "第一次写失败重试两次后成功，第二次一次成功");
});

test("Store.backupData：库内备份不写令牌，恢复副本同样脱敏", async () => {
  const token = "SUPER-SECRET-BACKUP-TOKEN";
  const { vault, written } = fakeVault();
  const { plugin } = fakePluginWith(vault, {
    version: 1,
    days: {},
    settings: { ...DEFAULT_SETTINGS, agentServerToken: token },
  });
  const store = new Store(plugin);
  await store.load();
  assert.equal(await store.backupData(true), 1);
  const backup = written.find(([p]) => p.startsWith("Sediment/backups/") && p.endsWith(".json"));
  assert.ok(backup, "备份文件已写入");
  assert.ok(!backup![1].includes(token), "备份不得含令牌");
  assert.match(backup![1], /"settings"/, "其它设置仍保留");
});

test("Store.restoreDataBackup：恢复数据域但保留当前令牌与设置", async () => {
  const backupName = "data-2026-11-20-080000-123-abcd.json";
  const backupPath = `Sediment/backups/${backupName}`;
  const { vault, written } = fakeVault([{ path: backupPath }]);
  written.push([backupPath, JSON.stringify({
    version: 1,
    days: { "2026-11-20": { wordsAdded: 77 } },
    settings: { ...DEFAULT_SETTINGS, agentServerToken: "OLD-TOKEN", agentAllowDelete: true },
  })]);
  const { plugin, saved } = fakePluginWith(vault, {
    version: 1,
    days: {},
    settings: { ...DEFAULT_SETTINGS, agentServerToken: "CURRENT-TOKEN", agentAllowDelete: false },
  });
  const store = new Store(plugin);
  await store.load();
  const result = await store.restoreDataBackup(backupName);
  assert.equal(result.recovery, "saved");
  const copy = written.find(([p]) => p === result.recoveryPath);
  assert.ok(copy && !copy[1].includes("CURRENT-TOKEN"), "恢复副本也不含令牌");
  const restored = saved[saved.length - 1] as { settings: { agentServerToken: string; agentAllowDelete: boolean } };
  assert.equal(restored.settings.agentServerToken, "CURRENT-TOKEN");
  assert.equal(restored.settings.agentAllowDelete, false, "旧备份的权限不得覆盖当前设置");
  assert.equal(store.getDay("2026-11-20").wordsAdded, 77);
});

test("redactConfigBackup：JSON / TOML / YAML 备份均移除 SEDIMENT_TOKEN", () => {
  assert.doesNotMatch(
    redactConfigBackup('{"env": {"SEDIMENT_TOKEN": "abc12345"}}'),
    /abc12345/
  );
  assert.doesNotMatch(redactConfigBackup('SEDIMENT_TOKEN = "abc12345"'), /abc12345/);
  assert.doesNotMatch(redactConfigBackup("SEDIMENT_TOKEN: abc12345"), /abc12345/);
  assert.doesNotMatch(redactConfigBackup("SEDIMENT_TOKEN = abc12345"), /abc12345/);
});

test("Store.listDataBackups：只列备份目录内 data 快照，按时间倒序", async () => {
  const { vault } = fakeVault([
    { path: "Sediment/backups/data-2026-11-19-080000-123-abcd.json", mtime: 200, size: 20 },
    { path: "Sediment/backups/data-2026-11-20-080000-123-abcd.json", mtime: 300, size: 30 },
    { path: "Sediment/backups/notes.json", mtime: 400, size: 5 },
    { path: "Sediment/backups/sub/data-nested.json", mtime: 500, size: 5 },
    { path: "data-root.json", mtime: 600, size: 5 },
    { path: "Sediment/backups/data-2026-11-18-0800.md", mtime: 700, size: 5 },
  ]);
  const { plugin } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();

  const backups = store.listDataBackups();

  assert.deepEqual(backups, [
    { name: "data-2026-11-20-080000-123-abcd.json", savedAt: 300, size: 30 },
    { name: "data-2026-11-19-080000-123-abcd.json", savedAt: 200, size: 20 },
  ]);
});

test("Store.restoreDataBackup：恢复备份、保留当前数据副本并重载内存态", async () => {
  const backupName = "data-2026-11-19-080000-123-abcd.json";
  const backupContent = JSON.stringify({
    version: 1,
    days: { "2026-11-19": { wordsAdded: 100 } },
    memos: [],
  });
  const { vault, written } = fakeVault([
    { path: `Sediment/backups/${backupName}`, mtime: 200, size: backupContent.length },
  ]);
  written.push([`Sediment/backups/${backupName}`, backupContent]);
  // 当前数据版本异常 → 阻塞；恢复后应解除。
  const { plugin, saved } = fakePluginWith(vault, { version: 99, days: {} });
  const store = new Store(plugin);
  await store.load();
  assert.equal(store.isPersistenceBlocked, true);

  const result = await store.restoreDataBackup(backupName);

  assert.equal(result.recovery, "saved");
  assert.ok(result.recoveryPath.startsWith(".obsidian/plugins/sediment/recovery/data-"));
  const copy = written.find(([p]) => p === result.recoveryPath);
  assert.deepEqual(JSON.parse(copy![1]), { version: 99, days: {} });
  assert.equal(store.isPersistenceBlocked, false);
  assert.equal(store.migrationWarning, null);
  assert.equal(store.getDay("2026-11-19").wordsAdded, 100);
  assert.equal((saved[saved.length - 1] as { version: number }).version, 1);
  await store.save();
  assert.equal(store.isPersistenceBlocked, false);
});

test("Store.restoreDataBackup：拒绝路径穿越与不存在的备份", async () => {
  const { vault } = fakeVault();
  const { plugin, saved } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();

  for (const name of ["../evil.json", "sub/data-x.json", "..\\evil.json", "data-..%2f.json", "evil.json"]) {
    await assert.rejects(() => store.restoreDataBackup(name), /备份文件名不合法/);
  }
  await assert.rejects(
    () => store.restoreDataBackup("data-1999-01-01-0000.json"),
    /备份不存在或已被清理/
  );
  assert.equal(saved.length, 0);
});

test("Store.restoreDataBackup：备份内容损坏时拒绝恢复", async () => {
  const backupName = "data-2026-11-19-080000-123-abcd.json";
  const { vault, written } = fakeVault([
    { path: `Sediment/backups/${backupName}`, mtime: 200, size: 10 },
  ]);
  const { plugin, saved } = fakePluginWith(vault, null);
  const store = new Store(plugin);
  await store.load();

  written.push([`Sediment/backups/${backupName}`, JSON.stringify({ version: 1, days: [] })]);
  await assert.rejects(() => store.restoreDataBackup(backupName), /备份内容损坏/);
  written.length = 0;
  written.push([`Sediment/backups/${backupName}`, "{not json"]);
  await assert.rejects(() => store.restoreDataBackup(backupName), /备份内容损坏/);
  assert.equal(saved.length, 0);
});

test("Agent 安全路径：拒绝穿越、系统目录和非 Markdown", () => {
  const cases = [
    "../secret.md",
    "notes/../../secret.md",
    ".obsidian/data.json",
    ".git/config",
    "notes/file.txt",
    "",
  ];
  for (const value of cases) {
    assert.throws(() => safeAgentPath(value, ".obsidian"), ApiError);
  }
  // 自定义配置目录同样拦截，不再依赖固定的 .obsidian 名称。
  assert.throws(() => safeAgentPath("config/data.json", "config"), ApiError);
});

test("Agent 安全路径：规范化反斜杠并保留合法路径", () => {
  assert.equal(safeAgentPath("notes\\daily\\2026.md", ".obsidian"), "notes/daily/2026.md");
  assert.equal(safeAgentPath("/notes//memo.md", ".obsidian"), "notes/memo.md");
  assert.equal(safeAgentPath("notes/config.md", "config"), "notes/config.md");
});

test("Store：工作日志保留上限，避免无界增长", () => {
  const store = new Store({} as unknown as ConstructorParameters<typeof Store>[0]);
  store.scheduleSave = () => {};
  for (let index = 0; index < 520; index += 1) {
    store.addWorkLog({
      id: `log-${index}`,
      date: "2026-11-20",
      time: "08:00",
      agent: "test",
      task: "task",
      summary: "summary",
      decisions: "",
      learnings: "",
      openQuestions: "",
      tags: [],
      files: [],
    });
  }
  assert.equal(store.data.workLogs.length, 500);
  assert.equal(store.data.workLogs[0].id, "log-519");
});

test("Store：速记保留上限，避免无界增长", () => {
  const store = new Store({} as unknown as ConstructorParameters<typeof Store>[0]);
  store.scheduleSave = () => {};
  for (let index = 0; index < 2020; index += 1) {
    store.addMemo({
      id: `memo-${index}`,
      date: "2026-11-20",
      time: "08:00",
      text: "memo",
      tags: [],
      converted: false,
      archived: false,
    });
  }
  assert.equal(store.data.memos.length, 2000);
  assert.equal(store.data.memos[0].id, "memo-2019");
});

test("语义检索分词：支持中文、英文和混合语言", () => {
  assert.ok(tokenizeSemanticText("配置 MCP").includes("配置"));
  assert.ok(tokenizeSemanticText("配置 MCP").includes("mcp"));
  assert.ok(tokenizeSemanticText("知识库 search").some((token) => token === "知识" || token === "识库"));
  assert.ok(tokenizeSemanticText("TF-IDF").includes("tf"));
});

test("语义检索分词：CJK 按 Unicode 脚本属性切分，扩展区生僻字也能召回", () => {
  // 𠮷（U+20BB7）、𠀀（U+20000）在 [\u3400-\u9fff] 之外，旧口径会整段漏掉。
  const tokens = tokenizeSemanticText("𠮷野家的𠀀");
  assert.ok(tokens.includes("𠮷野"), "扩展 B 区汉字应参与二元切分");
  assert.ok(tokens.includes("野家"), "同一段内的常用字仍正常切分");
  assert.ok(tokenizeSemanticText("𠀀").includes("𠀀"), "单字生僻字按单字入词");
  const lone = tokens.filter((token) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(token));
  assert.deepEqual(lone, [], "切分不得把代理对拆成孤立代理项");
});

test("幂等键：相同工具/调用者/参数稳定，参数变化则变化", () => {
  const first = idempotencyKey("write_note", "qoder", { path: "a.md", content: "x" });
  const second = idempotencyKey("write_note", "qoder", { content: "x", path: "a.md" });
  const changed = idempotencyKey("write_note", "qoder", { path: "a.md", content: "y" });
  assert.equal(first, second);
  assert.notEqual(first, changed);
});

test("审计脱敏：路径去掉查询串，已知令牌被替换", () => {
  assert.equal(redactAuditPath("notes/a.md?token=secret123&x=1"), "notes/a.md");
  assert.equal(redactAuditPath("notes/a.md#heading"), "notes/a.md");
  assert.equal(redactSecrets("token=secret123", ["secret123"]), "token=[REDACTED]");
});

test("Store.load：大批量历史数据规范化且不重复计数", async () => {
  const days: Record<string, unknown> = {};
  for (let index = 0; index < 400; index += 1) {
    const date = dateKey(addDays(new Date("2026-01-01T00:00:00"), index));
    days[date] = {
      wordsAdded: index % 7 === 0 ? -5 : index % 3,
      hourlyWords: [1, null, "2"],
      folderWords: null,
      contribution: 999,
    };
  }
  const store = new Store({ loadData: async () => ({ version: 1, days }) } as unknown as ConstructorParameters<typeof Store>[0]);
  await store.load();
  assert.equal(Object.keys(store.data.days).length, 400);
  const normalized = store.getDay("2026-01-01");
  assert.equal(normalized.wordsAdded, 0);
  assert.equal(normalized.hourlyWords.length, 24);
  assert.deepEqual(normalized.folderWords, {});
  assert.notEqual(normalized.contribution, 999);
});

test("computeDiff：逐行标记新增与删除，未变化行保留", () => {
  const lines = computeDiff("a\nb\nc", "a\nx\nc\nd");
  assert.equal(lines.filter((line) => line.type === "same").length, 2);
  assert.equal(lines.filter((line) => line.type === "remove").length, 1);
  assert.equal(lines.filter((line) => line.type === "add").length, 2);
  assert.equal(lines.find((line) => line.type === "remove")?.oldLine, "b");
  assert.ok(lines.some((line) => line.type === "add" && line.newLine === "d"));
});

test("computeDiffResult：仅裁剪未变更行时不应标记为差异降级", () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line${i}`);
  const after = [...lines];
  after[99] = "changed";
  const result = computeDiffResult(lines.join("\n"), after.join("\n"));
  assert.ok(result.lines.some((line) => line.type === "omit"), "应折叠未变更的长前缀");
  assert.equal(result.degraded, false, "裁剪只是显示优化，不应误报整段变更");
});

test("computeDiffResult：超大差异降级为整段替换并标记 degraded", () => {
  const huge = Array.from({ length: 20_001 }, (_, i) => `a${i}`).join("\n");
  const result = computeDiffResult(huge, "tiny");
  assert.equal(result.degraded, true);
  assert.ok(result.lines.some((line) => line.type === "remove"));
  assert.ok(result.lines.some((line) => line.type === "add"));
});

test("新客户端：agentCandidates 包含 Claude Code / Codex / Hermes / VS Code 四种格式", () => {
  const all = setupNs.allAgentCandidates("C:/Users/test", "C:/Users/test/AppData/Roaming");
  const ids = all.map((a) => a.id);
  for (const id of ["claude-code", "codex", "hermes", "vscode"]) {
    assert.ok(ids.includes(id), `应包含 ${id}`);
  }
  const codex = all.find((a) => a.id === "codex")!;
  assert.equal(codex.format, "toml");
  assert.ok(codex.configPath.endsWith("config.toml"));
  const hermes = all.find((a) => a.id === "hermes")!;
  assert.equal(hermes.format, "yaml");
  assert.ok(hermes.configPath.endsWith("config.yaml"));
  // Windows：Hermes 用 %LOCALAPPDATA%\hermes\，不是 Roaming 也不是 ~/.hermes
  const win = setupNs.allAgentCandidates("C:/Users/u", "C:/Users/u/AppData/Roaming", "C:/Users/u/AppData/Local");
  assert.ok(win.find((a) => a.id === "hermes")!.configPath.includes("AppData/Local"));
});

test("新客户端：Claude Code 使用 mcpServers（JSON），配置写入 mcpServers.sediment", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-claudecode-"));
  try {
    const cfgPath = path.join(tmp, ".claude.json");
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: {} }), "utf8");
    const target = setupNs.allAgentCandidates(tmp, tmp).find((a) => a.id === "claude-code")!;
    target.configPath = cfgPath;
    assert.equal(isAgentConfigured(target), false);
    configureAgent(fakeSetupPlugin(tmp), target);
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.ok(data.mcpServers.sediment, "应写入 mcpServers.sediment");
    assert.equal(isAgentConfigured(target), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("新客户端：Codex 写入 TOML [mcp_servers.sediment]，可重复覆盖", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-codex-"));
  try {
    const cfgPath = path.join(tmp, "config.toml");
    fs.writeFileSync(cfgPath, "model = \"gpt-6\"\n\n[mcp_servers.other]\ncommand = \"x\"\n", "utf8");
    const target = setupNs.allAgentCandidates(tmp, tmp).find((a) => a.id === "codex")!;
    target.configPath = cfgPath;
    configureAgent(fakeSetupPlugin(tmp), target);
    let raw = fs.readFileSync(cfgPath, "utf8");
    assert.match(raw, /\[mcp_servers\.sediment\]/);
    assert.match(raw, /command = "node"/);
    assert.match(raw, /SEDIMENT_TOKEN = "/);
    assert.match(raw, /\[mcp_servers\.other\]/, "其它段应保留");
    assert.equal(isAgentConfigured(target), true);
    // 重复写入不应产生两个 sediment 段
    configureAgent(fakeSetupPlugin(tmp), target);
    raw = fs.readFileSync(cfgPath, "utf8");
    assert.equal((raw.match(/\[mcp_servers\.sediment\]/g) || []).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("新客户端：Hermes 写入 YAML mcp_servers.sediment，可重复覆盖并保留其它键", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-hermes-"));
  try {
    const cfgPath = path.join(tmp, "config.yaml");
    fs.writeFileSync(cfgPath, "model: gpt-6\nmcp_servers:\n  other:\n    command: x\n", "utf8");
    const target = setupNs.allAgentCandidates(tmp, tmp).find((a) => a.id === "hermes")!;
    target.configPath = cfgPath;
    configureAgent(fakeSetupPlugin(tmp), target);
    let raw = fs.readFileSync(cfgPath, "utf8");
    assert.match(raw, /mcp_servers:/);
    assert.match(raw, /  sediment:/);
    assert.match(raw, /    command: "node"/);
    assert.match(raw, /^model: gpt-6$/m, "其它顶层键应保留");
    assert.match(raw, /  other:/, "其它 MCP 段应保留");
    assert.equal(isAgentConfigured(target), true);
    configureAgent(fakeSetupPlugin(tmp), target);
    raw = fs.readFileSync(cfgPath, "utf8");
    assert.equal((raw.match(/^  sediment:/gm) || []).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("新客户端：VS Code 使用 servers（JSON），configSnippet 输出对应结构", () => {
  const vscodeSnippet = JSON.parse(configSnippet(fakeSetupPlugin(""), "vscode"));
  assert.ok(vscodeSnippet.servers.sediment, "VS Code 片段应使用 servers 键");
  const codexSnippet = configSnippet(fakeSetupPlugin(""), "codex");
  assert.match(codexSnippet, /\[mcp_servers\.sediment\]/);
  const hermesSnippet = configSnippet(fakeSetupPlugin(""), "hermes");
  assert.match(hermesSnippet, /mcp_servers:/);
});
test("agentUsage：客户端标识超过上限时淘汰最久未调用的条目", () => {
  const usage: AgentUsageMap = {};
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  for (let i = 0; i < MAX_AGENT_KEYS + 5; i += 1) {
    recordAgentUsage(usage, `agent-${i}`, new Date(base + i * 1000).toISOString(), "GET /stats", base + i * 1000);
  }
  assert.equal(Object.keys(usage).length, MAX_AGENT_KEYS);
  assert.ok(usage[`agent-${MAX_AGENT_KEYS + 4}`], "最新调用的客户端必须保留");
  assert.equal(usage["agent-0"], undefined, "最久未调用的客户端应被淘汰");
});

test("diagnostics：超上限淘汰最旧，但每个分类保留底线", () => {
  // 生产数据是新记录在前：构造 370 条较新的 performance + 30 条更旧的 security。
  const newestFirst = [
    ...Array.from({ length: 370 }, (_, i) => ({
      time: new Date(2026, 0, 2, 0, 0, i % 60).toISOString(),
      category: "performance" as const,
      message: `p-${i}`,
    })),
    ...Array.from({ length: 30 }, (_, i) => ({
      time: new Date(2026, 0, 1, 0, 0, i).toISOString(),
      category: "security" as const,
      message: `s-${i}`,
    })),
  ];
  const kept = trimDiagnostics(newestFirst, 300);
  assert.equal(kept.length, 300);
  assert.equal(kept.filter((r) => r.category === "security").length, 30, "少量安全证据不能被刷屏分类挤掉");
  assert.equal(kept.filter((r) => r.category === "performance").length, 270);
  assert.equal(kept[0]?.message, "p-0", "新记录仍在最前");
});

test("日记目录同步：写入口与读入口不一致时不报告 changed", async () => {
  const { syncDailyNotesFolder } = await import("../../src/features/daily-notes-sync");
  const access = {
    get: () => "日记",
    set: () => true,
  };
  assert.equal(syncDailyNotesFolder(access, "日记", "Journal"), "changed");
  const mismatched = {
    get: () => "日记",
    set: () => false,
  };
  assert.equal(syncDailyNotesFolder(mismatched, "日记", "Journal"), "unavailable");
});

test("uninstall：删除桥接脚本及其目录，保留插件目录", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-uninstall-"));
  try {
    const pluginDir = path.join(tmp, ".obsidian", "plugins", "sediment");
    const bridge = path.join(pluginDir, "mcp-server", "index.mjs");
    fs.mkdirSync(path.dirname(bridge), { recursive: true });
    fs.writeFileSync(bridge, "#!/usr/bin/env node\n", "utf8");
    const vault = {
      configDir: ".obsidian",
      adapter: { getFullPath: (rel: string) => path.join(tmp, rel) },
    };
    const plugin = { app: { vault } } as unknown as SedimentPlugin;
    const result = uninstallMcp(plugin, [], true);
    assert.equal(result.bridge, true);
    assert.equal(result.failures.length, 0);
    assert.equal(fs.existsSync(bridge), false);
    assert.equal(fs.existsSync(path.join(pluginDir, "mcp-server")), false);
    assert.equal(fs.existsSync(pluginDir), true, "插件目录本身不能被删");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("streak：活跃天按任一指标判定，不被贡献取整断签", () => {
  const day = createEmptyDay();
  day.wordsAdded = 90; // 不足 100 词 → contribution 为 0
  assert.equal(computeContribution(day, DEFAULT_SETTINGS), 0);
  assert.equal(isActiveDay(day), true, "写了 90 字仍算活跃天");
  const idle = createEmptyDay();
  assert.equal(isActiveDay(idle), false);
});

test("toolDisplayName：写入/读取按方法区分，未知工具保留原名", () => {
  assert.equal(toolDisplayName("POST /patch-note"), "局部修改");
  assert.equal(toolDisplayName("GET /note"), "读取");
  assert.equal(toolDisplayName("POST /note"), "新建/覆盖");
  assert.equal(toolDisplayName("GET /semantic-search"), "检索");
  assert.equal(toolDisplayName("GET /tasks/overdue"), "待办");
  assert.equal(toolDisplayName("POST /add-knowledge"), "沉淀");
  assert.equal(toolDisplayName("POST /custom-thing"), "POST /custom-thing");
});

// ── 第三批：存储层保护（data.json 损坏时的保守保护） ─────────────────────────

/**
 * 模拟「磁盘上真的有 data.json」的假插件：loadData 可抛错/回 null，adapter 支持 exists/rename。
 * 行为对齐真实 Obsidian：改名的源文件不存在就抛错；saveData 之后 loadData 读回新内容。
 */
function corruptDataPlugin(options: {
  loadData: () => unknown;
  dataJsonExists?: boolean;
  backup?: { name: string; content: string };
}) {
  let present = options.dataJsonExists ?? true;
  const saved: unknown[] = [];
  const renamed: Array<[string, string]> = [];
  const written: Array<[string, string]> = [];
  const dataPath = ".obsidian/plugins/sediment/data.json";
  const backupPath = options.backup ? `Sediment/backups/${options.backup.name}` : "";
  const vault = {
    configDir: ".obsidian",
    // 不提供 getFullPath：restoreDataBackup 的软链校验会走 realpathSync，指向不存在的磁盘路径会抛错。
    adapter: {
      exists: async (p: string) => (p === dataPath ? present : p === backupPath),
      rename: async (from: string, to: string) => {
        if (from !== dataPath || !present) throw new Error(`ENOENT: ${from}`);
        present = false;
        renamed.push([from, to]);
      },
      read: async (p: string) => {
        if (p === backupPath && options.backup) return options.backup.content;
        throw new Error(`no such file: ${p}`);
      },
      write: async (p: string, content: string) => { written.push([p, content]); },
    },
    getFiles: () => [],
    getAbstractFileByPath: (p: string) => (p === backupPath && options.backup ? { path: p } : null),
    createFolder: async () => {},
  };
  const plugin = {
    manifest: { id: "sediment", dir: ".obsidian/plugins/sediment" },
    loadData: async () => (saved.length > 0 ? saved[saved.length - 1] : options.loadData()),
    saveData: async (data: unknown) => { saved.push(data); present = true; },
    app: { vault, fileManager: { trashFile: async () => {} } },
  };
  return {
    plugin: plugin as unknown as ConstructorParameters<typeof Store>[0],
    saved,
    renamed,
    written,
  };
}

test("Store.load：loadData 抛错时保守保护——不初始化空库、坏文件改名保留、阻塞写入", async () => {
  const ctx = corruptDataPlugin({
    loadData: () => { throw new Error("Unexpected token } in JSON at position 12"); },
  });
  const store = new Store(ctx.plugin);
  noticeMessages.length = 0;

  await store.load();

  assert.equal(store.dataCorrupted, true);
  assert.ok(store.corruptionReason.length > 0, "必须给出可读原因");
  assert.match(store.corruptionReason, /读取失败/);
  assert.equal(store.isPersistenceBlocked, true);
  // 不初始化空库：一次 saveData 都不能发生。
  assert.equal(ctx.saved.length, 0);
  // 坏文件按原字节改名保留（不解析、不重写）。
  assert.equal(ctx.renamed.length, 1);
  const [from, to] = ctx.renamed[0];
  assert.equal(from, ".obsidian/plugins/sediment/data.json");
  assert.match(to, /^\.obsidian\/plugins\/sediment\/data\.json\.corrupt-/);
  assert.equal(store.recoveryCopyPath, to);
  // 损坏必须留痕：诊断 + Notice。
  assert.ok(noticeMessages.some((message) => message.includes("读取失败")));
  assert.ok(store.data.diagnostics.some((record) => record.message.includes("读取失败")));

  // 阻塞期间 save / scheduleSave / backupData 都不能把空库写回磁盘。
  await store.save();
  store.scheduleSave(0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(() => store.backupData(true), /无法备份/);
  assert.equal(ctx.saved.length, 0);
  assert.equal(ctx.written.length, 0);
});

test("Store.resetToFreshData：解除阻塞并写入空库，已改名的恢复副本仍在", async () => {
  const ctx = corruptDataPlugin({
    loadData: () => { throw new Error("Unexpected end of JSON input"); },
  });
  const store = new Store(ctx.plugin);
  await store.load();
  assert.equal(store.dataCorrupted, true);
  const corruptPath = ctx.renamed[0][1];

  await store.resetToFreshData();

  assert.equal(store.dataCorrupted, false);
  assert.equal(store.corruptionReason, "");
  assert.equal(store.isPersistenceBlocked, false);
  assert.equal(ctx.saved.length, 1, "重置应写入一次空库");
  assert.deepEqual((ctx.saved[0] as { days: Record<string, unknown> }).days, {});
  // 恢复副本不能被清理掉。
  assert.deepEqual(ctx.renamed, [[".obsidian/plugins/sediment/data.json", corruptPath]]);
  assert.equal(store.recoveryCopyPath, corruptPath);
  // 解除阻塞后可以正常保存。
  await store.save();
  assert.equal(ctx.saved.length, 2);
});

test("Store.load：loadData 返回 null 但磁盘上 data.json 存在时同样按损坏处理", async () => {
  const ctx = corruptDataPlugin({ loadData: () => null, dataJsonExists: true });
  const store = new Store(ctx.plugin);

  await store.load();

  assert.equal(store.dataCorrupted, true);
  assert.ok(store.corruptionReason.length > 0);
  assert.equal(store.isPersistenceBlocked, true);
  assert.equal(ctx.renamed.length, 1, "坏文件同样改名保留");
  assert.equal(ctx.saved.length, 0);
  await store.save();
  assert.equal(ctx.saved.length, 0, "空库绝不能写回磁盘");
});

test("Store.load：loadData 返回 null 且磁盘上没有 data.json 时仍是全新安装", async () => {
  const ctx = corruptDataPlugin({ loadData: () => null, dataJsonExists: false });
  const store = new Store(ctx.plugin);

  await store.load();

  assert.equal(store.dataCorrupted, false);
  assert.equal(store.corruptionReason, "");
  assert.equal(store.isPersistenceBlocked, false);
  assert.equal(ctx.renamed.length, 0);
  await store.save();
  assert.equal(ctx.saved.length, 1);
});

test("Store.load：既无 manifest.dir 也无 vault.configDir 时定位不到 data.json —— 按「文件存在」保守处理", async () => {
  // 路径都拿不到时，唯一安全的方向是「别当全新安装」：下一次保存若用空库覆盖磁盘，
  // 原始数据就没了。所以必须进损坏保护，且不能对着空路径发起改名。
  const renamed: string[] = [];
  const plugin = {
    manifest: { id: "sediment" },
    loadData: async () => null,
    saveData: async () => { throw new Error("定位不到 data.json 时不得写入"); },
    app: {
      vault: {
        adapter: {
          exists: async () => false,
          rename: async (from: string) => { renamed.push(from); },
        },
      },
    },
  };
  const store = new Store(plugin as unknown as ConstructorParameters<typeof Store>[0]);
  noticeMessages.length = 0;

  await store.load();

  assert.equal(store.dataCorrupted, true, "定位不到路径时不得当作全新安装");
  assert.equal(store.isPersistenceBlocked, true);
  assert.deepEqual(renamed, [], "路径为空时不得对空路径发起改名");
});

test("Store.restoreDataBackup：损坏保护期间仍可从备份恢复并解除阻塞", async () => {
  const backupName = "data-2026-11-20-080000-123-abcd.json";
  const ctx = corruptDataPlugin({
    loadData: () => { throw new Error("Unexpected end of JSON input"); },
    backup: {
      name: backupName,
      content: JSON.stringify({ version: 1, days: { "2026-11-20": { wordsAdded: 42 } }, memos: [] }),
    },
  });
  const store = new Store(ctx.plugin);
  await store.load();
  assert.equal(store.dataCorrupted, true);

  const originalError = console.error;
  console.error = () => {};
  let result: Awaited<ReturnType<typeof store.restoreDataBackup>>;
  try {
    result = await store.restoreDataBackup(backupName);
  } finally {
    console.error = originalError;
  }

  // 坏文件在 load 阶段已改名保留，恢复时无需再存解析副本。
  assert.equal(result.recovery, "none");
  assert.equal(store.dataCorrupted, false);
  assert.equal(store.corruptionReason, "");
  assert.equal(store.isPersistenceBlocked, false);
  assert.equal(store.getDay("2026-11-20").wordsAdded, 42);
});

test("Store.logDiagnostic：diagnosticsEnabled=false 时不记录、不占配额", () => {
  const store = new Store({} as unknown as ConstructorParameters<typeof Store>[0]);
  store.data = { ...store.data, settings: { ...DEFAULT_SETTINGS, diagnosticsEnabled: false } };

  store.logDiagnostic("storage", "关闭后不应被记录", "detail", false);
  assert.equal(store.data.diagnostics.length, 0);

  // 重新打开后恢复记录：证明闸门只由开关决定，没有被上面的调用污染。
  store.data.settings.diagnosticsEnabled = true;
  store.logDiagnostic("storage", "打开后应被记录", undefined, false);
  assert.equal(store.data.diagnostics.length, 1);
  assert.equal(store.data.diagnostics[0].message, "打开后应被记录");
});


test("2.0.1 large changed ranges are bounded while change counts stay complete", () => {
  const old = Array.from({length: 5000}, (_, index) => "old" + index).join("\n");
  const next = Array.from({length: 5000}, (_, index) => "new" + index).join("\n");
  const result = computeDiffResult(old, next);
  assert.ok(result.lines.length <= 2000);
  assert.equal(result.addedCount, 5000);
  assert.equal(result.removedCount, 5000);
  assert.ok(result.truncated && result.degraded);
});

test("uninstall: bridge directory cleanup preserves unrelated files", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-uninstall-scope-"));
  try {
    const dir = path.join(tmp, ".obsidian", "plugins", "sediment", "mcp-server");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.mjs"), "bridge", "utf8");
    fs.writeFileSync(path.join(dir, "keep.txt"), "user data", "utf8");
    const plugin = { app: { vault: { configDir: ".obsidian", adapter: { getFullPath: (rel: string) => path.join(tmp, rel) } } } } as unknown as SedimentPlugin;
    assert.equal(uninstallMcp(plugin, [], true).bridge, true);
    assert.equal(fs.existsSync(path.join(dir, "index.mjs")), false);
    assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "user data");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("audit: refuses a snapshot file or directory symlink outside the vault", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-snapshot-scope-"));
  try {
    const root = path.join(tmp, "vault"), outside = path.join(tmp, "outside");
    const dir = path.join(root, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.md"), "outside data", "utf8");
    fs.symlinkSync(path.join(outside, "secret.md"), path.join(dir, "linked.md"), "file");
    const ctx = fakeConfirmPlugin({ enableAuditSnapshot: true });
    (ctx.plugin.app.vault as unknown as { adapter: unknown }).adapter = { getFullPath: (rel: string) => path.join(root, rel) };
    assert.equal(readBackupResult(ctx.plugin as never, "linked.md").ok, false);
    fs.unlinkSync(path.join(dir, "linked.md")); fs.rmdirSync(dir);
    fs.symlinkSync(outside, dir, "junction");
    assert.throws(() => ctx.api.backupNote("notes/a.md", "snapshot"), /snapshot/i);
    assert.deepEqual(fs.readdirSync(outside), ["secret.md"]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("configureAgent: refuses a client backup symlink rather than modifying its target", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-config-scope-"));
  try {
    const cfg = path.join(tmp, "opencode.json"), external = path.join(tmp, "keep.txt");
    fs.writeFileSync(cfg, '{"mcp":{}}', "utf8"); fs.writeFileSync(external, "user data", "utf8");
    fs.symlinkSync(external, cfg + ".bak", "file");
    assert.throws(() => configureAgent(fakeSetupPlugin(tmp), openCodeTarget(cfg)));
    assert.equal(fs.readFileSync(external, "utf8"), "user data");
    assert.equal(fs.readFileSync(cfg, "utf8"), '{"mcp":{}}');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});


test("configureAgent rejects a path not present in the real client allowlist", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-client-unlisted-"));
  try {
    const file = path.join(tmp, "arbitrary.json");
    fs.writeFileSync(file, '{"mcp":{}}', "utf8");
    assert.throws(() => configureAgentNative(fakeSetupPlugin(tmp), openCodeTarget(file)), /allowlist/);
    assert.equal(fs.readFileSync(file, "utf8"), '{"mcp":{}}');
    assert.equal(fs.existsSync(file + ".bak"), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("audit: snapshot retention preserves unindexed files and restores through the vault adapter", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-snapshot-adapter-"));
  try {
    const root = path.join(tmp, "vault"), dir = path.join(root, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(dir, `keep-${i}.txt`), "user data", "utf8");
    const ctx = fakeConfirmPlugin({ enableAuditSnapshot: true });
    const reads: string[] = [];
    (ctx.plugin.app.vault as unknown as { adapter: unknown }).adapter = {
      getFullPath: (rel: string) => path.join(root, rel),
      read: async (rel: string) => { reads.push(rel); return fs.readFileSync(path.join(root, rel), "utf8"); },
    };
    const id = ctx.api.backupNote("notes/a.md", "snapshot");
    assert.equal(fs.readdirSync(dir).length, 202);
    const { readBackupThroughVault } = await import("../../src/features/audit");
    assert.deepEqual(await readBackupThroughVault(ctx.plugin as never, id), { ok: true, content: "snapshot" });
    assert.deepEqual(reads, [`.obsidian/plugins/sediment/backups/${id}`]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
