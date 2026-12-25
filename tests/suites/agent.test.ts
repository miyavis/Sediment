// agent — 从 unit.test.ts 拆出，helpers 来自 ../helpers
import { test } from "node:test";
import { normalizeSettings } from "../../src/data/store-sanitize";
import { features, toggleFeature, FEATURES } from "../../src/modules";
import { needsReview, reviewRisk } from "../../src/agent/review-policy";
import { recoveryTarget, restoreSet, scanChanges } from "../../src/features/change-sets";
import assert from "node:assert/strict";
import { Notice, TFile, type Plugin } from "obsidian";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { runBridge } from "../../scripts/node-fixture.mjs";
import { contentHash } from "../../src/utils/hash";
import { configureAgent, configSnippet, isAgentConfigured, resolveBridgePath } from "../../src/agent/setup";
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
import { DashboardView } from "../../src/views/dashboard-view";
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
import { AgentApi, ApiError, safeAgentPath, stampAgentProvenance, generateToken } from "../../src/agent/api";
import { FileBridge } from "../../src/features/file-bridge";
import { reconcilePendingWrites, markStaleByPaths } from "../../src/agent/reconcile";
import { SemanticIndex, tokenizeSemanticText } from "../../src/agent/semantic";
import { AgentServer, sanitizeServerError, tokensMatch } from "../../src/agent/server";
import { idempotencyKey, redactAuditPath, redactSecrets, IdempotencyStore } from "../../src/agent/security";
import { computeDiff } from "../../src/ui/diff-modal";
import { restoreBackup } from "../../src/features/audit";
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
import { TFileWithPath, day, settings, accessSettings, fakeStore, LayoutFn, layoutFn, fakeSetupPlugin, openCodeTarget, fakeVault, fakePluginWith, fakeAgentPlugin, TFileStub, asApiError, HoldResult, memoryVault, fakeConfirmPlugin, pendingIdOf, newTFile, noticeMessages, fakeClock, trackerHarness, pomodoroHarness, memoryStorage, memoHarness, rawHttp, seedAgentMemo, pendingRecord, fakeHealthPlugin, fakeSemanticPlugin, fakeEmbed, migrationHarness, fakeBridgeHarness, proposalPath, decisionPath, freePort } from "../helpers";
test("access：splitList 支持全角逗号与空白项", () => {
  assert.deepEqual(splitList("a，b, c ,,d，"), ["a", "b", "c", "d"]);
  assert.deepEqual(splitList(""), []);
});

test("access：allow-all 分支放行非黑名单路径（白名单为空也放行）", () => {
  const s = { ...accessSettings, agentAccessMode: "allow-all" as const, agentAllowedFolders: "" };
  assert.equal(isPathAllowedByMode("公开/a.md", s), true);
  assert.equal(isPathAllowedByMode("私有/a.md", s), false, "allow-all 也要过黑名单");
});

test("access：create/overwrite/delete 操作矩阵", () => {
  const matrix: Array<["create" | "overwrite" | "delete", keyof SedimentSettings]> = [
    ["create", "agentAllowCreate"],
    ["overwrite", "agentAllowOverwrite"],
    ["delete", "agentAllowDelete"],
  ];
  for (const [operation, key] of matrix) {
    for (const allowed of [true, false]) {
      const s = {
        ...accessSettings,
        agentAllowCreate: false,
        agentAllowOverwrite: false,
        agentAllowDelete: false,
        [key]: allowed,
      };
      assert.equal(isOperationAllowed(operation, s), allowed, `${operation}=${allowed}`);
    }
  }
});

test("access：未知 agentAccessMode fail-closed（M3）", () => {
  const bogus = {
    ...accessSettings,
    agentAccessMode: "yolo" as unknown as typeof accessSettings.agentAccessMode,
    agentAllowedFolders: "",
  };
  assert.equal(isPathAllowedByMode("公开/a.md", bogus), false, "未知模式不得放全库");
  const bogusWithList = { ...bogus, agentAllowedFolders: "公开" };
  assert.equal(isPathAllowedByMode("公开/a.md", bogusWithList), true, "未知模式按白名单处理");
  assert.equal(isPathAllowedByMode("其他/a.md", bogusWithList), false);
});

test("access：isSafePathSegmentName 拦截路径穿越分类（M1 规则）", () => {
  assert.equal(isSafePathSegmentName("技术"), true);
  assert.equal(isSafePathSegmentName("a/b"), false);
  assert.equal(isSafePathSegmentName("a\\b"), false);
  assert.equal(isSafePathSegmentName("../evil"), false);
  assert.equal(isSafePathSegmentName("a..b"), false);
});

test("H6：completeTask 受 patch 与黑名单门禁约束", async () => {
  const denied = fakeAgentPlugin({ deniedFolders: "私有" });
  await assert.rejects(denied.api.completeTask("私有/a.md", 3), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403;
  });
  assert.equal(denied.calls.complete.length, 0, "被拒绝时不得落到 TaskManager");

  const noPatch = fakeAgentPlugin({ agentAllowPatch: false });
  await assert.rejects(noPatch.api.completeTask("公开/a.md", 3), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && e.status === 403;
  });

  const ok = fakeAgentPlugin();
  await assert.doesNotReject(ok.api.completeTask("公开\\a.md", 3));
  assert.ok(ok.calls.complete.length === 1 && ((ok.calls.complete[0] as unknown[])[0] as string) === "公开/a.md");
});

test("H6：delegateTask 需要 read 权限且受白名单约束（含日记目标路径）", async () => {
  const { api, calls } = fakeAgentPlugin({
    agentAccessMode: "allowlist",
    agentAllowedFolders: "知识",
    agentAllowRead: true,
  });
  await assert.rejects(api.delegateTask("私有/a.md", 2), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN";
  });
  assert.equal(calls.delegate.length, 0);
  // A1 收口：源笔记在白名单内也不够——delegate 落盘目标是当天日记，
  // 白名单不含日记目录时同样拒绝（旧行为只查源路径，属越权旁路）。
  await assert.rejects(api.delegateTask("知识/a.md", 2), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && /daily/.test(e.message);
  });
  assert.equal(calls.delegate.length, 0);

  const ok = fakeAgentPlugin({
    agentAccessMode: "allowlist",
    agentAllowedFolders: `知识, ${DEFAULT_SETTINGS.dailyNoteFolder}`,
    agentAllowRead: true,
  });
  await assert.doesNotReject(ok.api.delegateTask("知识/a.md", 2));
  assert.equal(ok.calls.delegate.length, 1);
});

test("H6：snapshotTasks 写当天日记前过 patch 门禁", async () => {
  const { api, calls } = fakeAgentPlugin({ deniedFolders: DEFAULT_SETTINGS.dailyNoteFolder, agentAllowPatch: true });
  await assert.rejects(api.snapshotTasks(), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN";
  });
  assert.equal(calls.snapshot.length, 0, "被拒绝时不得写日记");

  // 日记已存在时按 patch 过门禁：patch=false 必须拒（日记缺失时按 create，见「终审 3」）。
  const existingDaily = dailyNotePath(settings(), new Date());
  const noPatch = fakeAgentPlugin({ agentAllowPatch: false }, {
    plugin: {
      app: {
        vault: { getAbstractFileByPath: (p: string) => (p === existingDaily ? new TFileWithPath(p) : null) },
        metadataCache: { getFileCache: () => undefined, resolvedLinks: {} },
      },
    },
  });
  await assert.rejects(noPatch.api.snapshotTasks(), (error) => asApiError(error).code === "OPERATION_DENIED");

  const ok = fakeAgentPlugin();
  assert.deepEqual(await ok.api.snapshotTasks(), { count: 3 });
});

test("H6：revertAgentChange 恢复前按快照路径过 overwrite 门禁", async () => {
  const snapshots = [{ id: "s1", path: "私有/a.md", time: "2026-11-20T00:00:00Z", tool: "t", agent: "a" }];
  // 本组测黑名单与覆盖开关的顺序：允许覆盖时黑名单先拒绝；关闭覆盖时操作门禁先拒绝。
  const { api } = fakeAgentPlugin({ deniedFolders: "私有", agentAllowOverwrite: true }, { data: { snapshots } });
  await assert.rejects(api.revertAgentChange("s1"), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403;
  });

  const noOverwrite = fakeAgentPlugin({ agentAllowOverwrite: false }, { data: { snapshots } });
  await assert.rejects(noOverwrite.api.revertAgentChange("s1"), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED";
  });
});

test("P1-3：回滚空笔记的挂起项目标必须存在，不能按空 before 推成「新建」", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "" });
  const held = ctx.api.holdForConfirm(
    "revert_agent_change",
    "notes/a.md",
    "revert_agent_change",
    { id: "snap-1" },
    "",
    "备份正文"
  ) as HoldResult;
  pendingIdOf(held);
  const record = ctx.pendingWrites[0];
  assert.equal(record.expectAbsent, false, "回滚目标文件已存在，不能要求目标不存在");
  await ctx.api.assertPendingUnchanged(record);
});

test("H7：语义检索遵守白名单模式，越权文档不出现在结果与摘要里", async () => {
  const files = [new TFileWithPath("知识/甲.md"), new TFileWithPath("私有/乙.md")];
  const texts: Record<string, string> = {
    "知识/甲.md": "这是关于配置管理的笔记",
    "私有/乙.md": "私密内容：配置了秘密参数",
  };
  const s = settings({
    agentAccessMode: "allowlist",
    agentAllowedFolders: "知识",
    deniedFolders: "",
    deniedTags: "",
  });
  const plugin = {
    store: { settings: s, logDiagnostic: () => {} },
    app: {
      vault: {
        getMarkdownFiles: () => files,
        cachedRead: async (file: TFile) => texts[file.path] ?? "",
        getAbstractFileByPath: (p: string) => files.find((f) => f.path === p) ?? null,
      },
      metadataCache: { getFileCache: () => undefined },
    },
  };
  const index = new SemanticIndex(plugin as never);
  const hits = await index.search("配置", 10);
  const paths = hits.map((hit) => hit.path);
  assert.ok(paths.includes("知识/甲.md"), "白名单内文档应命中");
  assert.ok(!paths.includes("私有/乙.md"), "白名单外文档必须被过滤");
});

test("语义索引：单个文件读取失败只跳过该文件，embedding 结果仍可用", async () => {
  const { plugin } = fakeSemanticPlugin(
    { "知识/good.md": "apple 配置说明", "知识/bad.md": "banana 私密" },
    { semanticEngine: "embedding", embeddingEndpoint: "http://127.0.0.1:11434", embeddingModel: "test" }
  );
  const vault = (plugin as any).app.vault as { cachedRead: (file: { path: string }) => Promise<string> };
  const original = vault.cachedRead.bind(vault);
  vault.cachedRead = async (file) => {
    if (file.path === "知识/bad.md") throw new Error("ENOENT");
    return original(file);
  };
  const index = new SemanticIndex(plugin, fakeEmbed);
  const hits = await index.search("apple", 10);
  assert.deepEqual(hits.map((hit) => hit.path), ["知识/good.md"]);
  assert.equal(hits[0].matchSource, "embedding", "单文件读失败不应让整库回退 TF-IDF");
});

test("addKnowledge：frontmatter 值中的换行被单行化，防注入（3.3）", async () => {
  const created: Array<{ path: string; content: string }> = [];
  const plugin = {
    store: {
      settings: settings({ agentWorkMode: "auto" }),
      data: { snapshots: [] },
      logDiagnostic: () => {},
      updateDay: () => {},
    },
    app: {
      vault: {
        getAbstractFileByPath: () => null,
        createFolder: async () => {},
        create: async (p: string, c: string) => { created.push({ path: p, content: c }); return new TFileStub(p); },
      },
      metadataCache: { getFileCache: () => undefined },
    },
    tracker: { markAgentWrite: () => {} },
  };
  const api = new AgentApi(plugin as never);
  await api.addKnowledge({
    title: "测试",
    content: "正文",
    category: "技术\n恶意字段: injected",
    agent: "evil\nSediment_status: accepted",
  });
  const content = created[0].content;
  // 不得出现被注入的独立 frontmatter 行。
  assert.doesNotMatch(content, /^恶意字段: injected$/m);
  assert.doesNotMatch(content, /^Sediment_status: accepted$/m);
  const fm = content.split("---")[1];
  // 换行被替换为空格，仍在单行内。
  assert.match(fm, /category: 技术/);
});

test("M1：addKnowledge 非法 category 回退默认分类并说明", async () => {
  const created: Array<{ path: string; content: string }> = [];
  const plugin = {
    store: {
      settings: settings({ agentWorkMode: "auto" }),
      data: { snapshots: [] },
      logDiagnostic: () => {},
      updateDay: () => {},
    },
    app: {
      vault: {
        getAbstractFileByPath: () => null,
        createFolder: async () => {},
        create: async (p: string, c: string) => {
          created.push({ path: p, content: c });
          return new TFileStub(p);
        },
      },
      metadataCache: { getFileCache: () => undefined },
    },
    tracker: { markAgentWrite: () => {} },
  };
  const api = new AgentApi(plugin as never);

  const knowledgeRoot = DEFAULT_SETTINGS.knowledgeFolder;
  const evil = await api.addKnowledge({ title: "沉淀", content: "正文", category: "../../evil" });
  assert.ok(!evil.path.includes(".."), `路径不得含 ..：${evil.path}`);
  assert.ok(evil.path.startsWith(`${knowledgeRoot}/技术/`), `应回退到默认分类：${evil.path}`);
  assert.ok(evil.note && evil.note.length > 0, "返回信息需说明分类被回退");

  const good = await api.addKnowledge({ title: "沉淀", content: "正文", category: "方法" });
  assert.ok(good.path.startsWith(`${knowledgeRoot}/方法/`));
  assert.equal(good.note, undefined);
  assert.equal(created.length, 2, "两次调用都应真实落盘");
});

test("addKnowledge：绝对路径与盘符显式拒绝，不被 normalizeFolder 静默改写", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  for (const folder of ["/绝对/路径", "C:/绝对/路径", "C:\\绝对\\路径"]) {
    await assert.rejects(
      ctx.api.addKnowledge({ title: "x", content: "y", folder }),
      (error) => {
        const e = asApiError(error);
        return e.code === "FORBIDDEN" && e.status === 403;
      }
    );
  }
  assert.equal(ctx.files.size, 0, "被拒时不得落盘");
});

test("令牌比较：SHA-256 定长 + timingSafeEqual，长度不等不抛异常", () => {
  assert.equal(tokensMatch("secret-token", "secret-token"), true);
  assert.equal(tokensMatch("secret-token", "secret-tokeX"), false);
  assert.equal(tokensMatch("short", "much-longer-token"), false);
  assert.equal(tokensMatch("", ""), true);
});

test("generateToken：CSPRNG 不可用时抛错而非弱化随机（A7）", () => {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  const original = cryptoObj?.getRandomValues?.bind(cryptoObj);
  try {
    if (cryptoObj) {
      (cryptoObj as { getRandomValues: unknown }).getRandomValues = () => {
        throw new Error("no cspng");
      };
    } else {
      (globalThis as { crypto?: unknown }).crypto = {
        getRandomValues: () => { throw new Error("no cspng"); },
      };
    }
    assert.throws(() => generateToken());
  } finally {
    if (cryptoObj && original) {
      (cryptoObj as { getRandomValues: unknown }).getRandomValues = original;
    } else {
      delete (globalThis as { crypto?: unknown }).crypto;
    }
  }
  // 正常路径生成 32 位十六进制令牌。
  const token = generateToken();
  assert.match(token, /^[0-9a-f]{32}$/);
});

test("getActiveContext：白名单外与禁访标签笔记不得泄露正文", () => {
  function pluginFor(settingsOverride: Record<string, unknown>) {
    const activeFile = new TFileStub("其他/私密.md");
    return {
      store: { settings: { ...DEFAULT_SETTINGS, ...settingsOverride } },
      app: {
        workspace: {
          getActiveFile: () => activeFile,
          getLeavesOfType: () => [],
          activeEditor: {
            editor: {
              getSelection: () => "选中文本",
              getCursor: () => ({ line: 0, ch: 0 }),
              getLine: () => "正文",
              lineCount: () => 1,
              getRange: () => "正文段落",
            },
          },
        },
        metadataCache: {
          getFileCache: (f: { path: string }) =>
            f.path === "其他/私密.md" && (settingsOverride as { denyTag?: boolean }).denyTag
              ? { tags: [{ tag: "#secret" }], frontmatter: {} }
              : undefined,
        },
      },
    } as never;
  }

  // allowlist 模式、文件不在白名单 → 拒绝
  const outside = new AgentApi(
    pluginFor({ agentAccessMode: "allowlist", agentAllowedFolders: "知识" })
  );
  assert.equal(outside.getActiveContext().file, null);

  // 命中黑/白名单 → 放行
  const allowed = new AgentApi(
    pluginFor({ agentAccessMode: "allowlist", agentAllowedFolders: "其他" })
  );
  assert.equal(allowed.getActiveContext().file, "其他/私密.md");

  // 带禁访标签 → 拒绝（即使路径在白名单内）
  const tagged = new AgentApi(
    pluginFor({ agentAccessMode: "allowlist", agentAllowedFolders: "其他", denyTag: true, deniedTags: "secret" })
  );
  assert.equal(tagged.getActiveContext().file, null);
});

test("只读接口：禁止标签笔记不得经元数据 / 图谱接口泄露", async () => {
  const ctx = fakeConfirmPlugin({ deniedTags: "secret" }, { "笔记/secret.md": "#secret\n" });
  ctx.plugin.app.metadataCache.getFileCache = () => ({ tags: [{ tag: "#secret" }], frontmatter: {} });
  await assert.rejects(() => ctx.api.getNoteMetadata("笔记/secret.md"), /禁止访问的标签/);
  assert.throws(() => ctx.api.getGraphNeighbors("笔记/secret.md"), /禁止访问的标签/);
});

test("只读接口：目标不存在返回 NOT_FOUND/404，禁访标签返回 FORBIDDEN/403", async () => {
  const ctx = fakeConfirmPlugin({ deniedTags: "secret" }, { "笔记/secret.md": "#secret\n" });
  ctx.plugin.app.metadataCache.getFileCache = () => ({ tags: [{ tag: "#secret" }], frontmatter: {} });
  for (const call of [
    () => ctx.api.readNote("notes/missing.md"),
    () => ctx.api.getNoteMetadata("notes/missing.md"),
  ]) {
    await assert.rejects(call, (error) => {
      const e = asApiError(error);
      return e.code === "NOT_FOUND" && e.status === 404;
    });
  }
  assert.throws(() => ctx.api.getGraphNeighbors("notes/missing.md"), (error) => {
    const e = asApiError(error);
    return e.code === "NOT_FOUND" && e.status === 404;
  });
  await assert.rejects(ctx.api.readNote("笔记/secret.md"), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403;
  });
});

test("写入接口：create 命中已存在笔记返回 CONFLICT/409，而不是 500", async () => {
  const ctx = fakeConfirmPlugin({}, { "notes/a.md": "原文" });
  await assert.rejects(ctx.api.writeNote("notes/a.md", "x", "create"), (error) => {
    const e = asApiError(error);
    return e.code === "CONFLICT" && e.status === 409;
  });
});

test("写路径：目标文件带禁止标签时 assertPathAllowed 拒绝（A3）", () => {
  // obsidian.d.ts 声明 TFile 无参构造；测试桩接受 path，运行时 instanceof 需要真实桩类。
  const file = new (TFile as unknown as new (path: string) => TFile)("笔记/secret.md");
  const plugin = {
    store: {
      // 显式开启覆盖：本组验证的是禁访标签门禁，而不是覆盖默认值。
      settings: { ...DEFAULT_SETTINGS, deniedTags: "secret", agentAccessMode: "allow-all", agentAllowOverwrite: true },
      logDiagnostic: () => {},
    },
    app: {
      vault: { getAbstractFileByPath: (p: string) => (p === "笔记/secret.md" ? file : null) },
      metadataCache: { getFileCache: () => ({ tags: [{ tag: "#secret" }], frontmatter: {} }) },
    },
  } as never;
  const api = new AgentApi(plugin);
  assert.throws(
    () => api.assertPathAllowed("笔记/secret.md", "overwrite"),
    (e: unknown) => e instanceof ApiError && e.code === "FORBIDDEN"
  );
  // 读路径不应因本守卫抛错（标签门禁在读路径另有实现）。
  assert.throws(() => api.assertPathAllowed("笔记/secret.md", "read"), (error: unknown) => error instanceof ApiError && error.code === "FORBIDDEN");
});

test("confirm 档：writeNote 挂起不落盘；采纳落盘、驳回丢弃、门禁先于挂起", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const held = (await ctx.api.writeNote("notes/a.md", "agent 内容", "create")) as HoldResult;
  const id = pendingIdOf(held);
  assert.match(held.message ?? "", /confirm 模式下写入已挂起待审/);
  assert.equal(ctx.files.has("notes/a.md"), false, "挂起期间不得落盘");
  assert.equal(ctx.pendingWrites.length, 1);
  assert.equal(ctx.pendingWrites[0].tool, "write_note");
  assert.equal(ctx.pendingWrites[0].after, "agent 内容");
  assert.deepEqual(ctx.pendingWrites[0].request.args.path, "notes/a.md");

  await ctx.api.approvePendingWrite(id);
  assert.equal(ctx.files.get("notes/a.md"), "agent 内容", "采纳后按原请求真正落盘");
  assert.equal(ctx.pendingWrites.length, 0);
  assert.ok(ctx.diagnostics.some((d) => /采纳并落盘/.test(d.message)));
  const auditData = (ctx.store as unknown as {
    data: { toolCalls: Array<{ path: string }>; reviewedChanges: Record<string, unknown> };
  }).data;
  assert.ok(Object.keys(auditData.reviewedChanges).length > 0, "采纳后自动标记调用已审查，不再需要二次点击");

  const second = (await ctx.api.writeNote("notes/b.md", "x", "create")) as HoldResult;
  ctx.api.rejectPendingWrite(pendingIdOf(second));
  assert.equal(ctx.files.has("notes/b.md"), false);
  assert.equal(ctx.pendingWrites.length, 0);
  assert.equal(auditData.toolCalls.filter((c) => c.path === "notes/b.md").length, 0, "驳回后不留幽灵调用行");
  assert.ok(ctx.diagnostics.some((d) => d.category === "security" && /驳回并丢弃/.test(d.message)));
  // 驳回与采纳都要在审计时间线永久留痕（C1/C2）。
  assert.ok((ctx.store as { data: { writeDecisions: unknown[] } }).data.writeDecisions.some((d) => (d as { decision: string }).decision === "rejected"));
  assert.ok((ctx.store as { data: { writeDecisions: unknown[] } }).data.writeDecisions.some((d) => (d as { decision: string }).decision === "approved"));

  assert.throws(() => ctx.api.rejectPendingWrite("nope"), (error) => asApiError(error).code === "NOT_FOUND");
  await assert.rejects(ctx.api.approvePendingWrite("nope"), (error) => asApiError(error).code === "NOT_FOUND");

  // 顺序契约：权限检查 → confirm 拦截。黑名单目录直接 403，不产生挂起项。
  const denied = fakeConfirmPlugin({ agentWorkMode: "confirm", deniedFolders: "notes" });
  await assert.rejects(denied.api.writeNote("notes/c.md", "x"), (error) => asApiError(error).code === "FORBIDDEN");
  assert.equal(denied.pendingWrites.length, 0, "越权写入不得转挂起");
});

test("confirm 档：挂起后目标内容被改 → 采纳报 CONTENT_CHANGED，不落盘且保留待审", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, { "notes/a.md": "原文\n" });
  const held = (await ctx.api.writeNote("notes/a.md", "新文", "overwrite")) as HoldResult;
  const id = pendingIdOf(held);
  assert.ok(ctx.pendingWrites[0].beforeHash, "挂起时记录 before 哈希");
  ctx.files.set("notes/a.md", "被人改过\n");
  await assert.rejects(
    ctx.api.approvePendingWrite(id),
    (error) => asApiError(error).code === "CONTENT_CHANGED"
  );
  assert.equal(ctx.files.get("notes/a.md"), "被人改过\n", "不得覆盖人工修改");
  assert.equal(ctx.pendingWrites.length, 1, "被拒后保留待审项供驳回");

  // 新建类：挂起后目标被抢先创建也不能覆盖。
  const ctx2 = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const held2 = (await ctx2.api.writeNote("notes/b.md", "x", "create")) as HoldResult;
  ctx2.files.set("notes/b.md", "抢先创建");
  await assert.rejects(
    ctx2.api.approvePendingWrite(pendingIdOf(held2)),
    (error) => asApiError(error).code === "CONTENT_CHANGED"
  );
});

test("confirm 档：并发请求各自结算调用流水；同一待审并发采纳只落盘一次", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const callA = ctx.store.logToolCall({
    time: new Date().toISOString(), tool: "POST /note", agent: "alice", path: "notes/a.md",
  });
  const callB = ctx.store.logToolCall({
    time: new Date().toISOString(), tool: "POST /note", agent: "bob", path: "notes/b.md",
  });
  const heldA = (await ctx.api.writeNote("notes/a.md", "A", "create", false,
    ctx.api.callMeta("POST /note", "alice", callA))) as HoldResult;
  const heldB = (await ctx.api.writeNote("notes/b.md", "B", "create", false,
    ctx.api.callMeta("POST /note", "bob", callB))) as HoldResult;
  assert.equal(callA.pendingId, pendingIdOf(heldA), "A 的调用绑定 A 的待审");
  assert.equal(callB.pendingId, pendingIdOf(heldB), "B 的调用绑定 B 的待审");

  const [first, second] = await Promise.allSettled([
    ctx.api.approvePendingWrite(pendingIdOf(heldA)),
    ctx.api.approvePendingWrite(pendingIdOf(heldA)),
  ]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  if (second.status === "rejected") {
    assert.equal(asApiError(second.reason).code, "PENDING_IN_FLIGHT");
  }
  assert.equal(ctx.files.get("notes/a.md"), "A", "不得重复落盘");
  assert.ok((ctx.files.get("notes/a.md") || "").indexOf("B") < 0);
});

test("confirm 档：claim/completeAgentTask 挂起不直接改标签；addKnowledge 反斜杠逃逸被拒", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, {
    "Sediment/daily/2026-11-21.md": "---\ndate: 2026-11-21\n---\n- [ ] x\n",
  });
  const memo = {
    id: "m1", date: "2026-11-21", time: "10:00", text: "交给 agent", tags: ["to-agent"],
    converted: false,
  };
  ctx.store.data.memos.push(memo);
  const lease = { runId: "test-run", leaseToken: "ab".repeat(32) };
  const held = (await ctx.api.claimAgentTask("m1", false, { taskRaw: { ...lease, revision: 0, commandId: "claim" } })) as HoldResult;
  assert.ok(held.pending);
  assert.deepEqual(memo.tags, ["to-agent"], "挂起期间不得直接改标签");
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.ok(memo.tags.includes("agent-in-progress"), "采纳后才改标签");

  ctx.files.set("result.md", "verified result");
  const heldDone = (await ctx.api.completeAgentTask("m1", "result.md", false, { taskRaw: { ...lease, revision: 1, commandId: "submit" } })) as HoldResult;
  assert.ok(heldDone.pending);
  await ctx.api.approvePendingWrite(pendingIdOf(heldDone));
  assert.ok(memo.tags.includes("agent-task-review"));
  await ctx.api.completeAgentTask("m1", undefined, true);
  assert.ok(memo.tags.includes("agent-done"));

  await assert.rejects(
    ctx.api.addKnowledge({ title: "x", content: "y", folder: "..\\..\\evil" }),
    (error) => asApiError(error).code === "FORBIDDEN"
  );
});

test("confirm 档：从 data.json 恢复的挂起写入仍可按原请求重放落盘", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, { "notes/x.md": "旧内容\n" });
  // 模拟重启后从 data.json 载入的待审项（内容与哈希已冻结）。
  ctx.pendingWrites.push({
    id: "pw-restored", time: new Date().toISOString(), tool: "write_note", agent: "qoder",
    path: "notes/x.md", request: { kind: "write_note", args: { path: "notes/x.md", content: "重启后落盘", mode: "overwrite" } },
    before: "旧内容\n", beforeHash: contentHash("旧内容\n"), after: "重启后落盘", expectAbsent: false,
  });
  await ctx.api.approvePendingWrite("pw-restored");
  assert.equal(ctx.files.get("notes/x.md"), "重启后落盘");
  assert.equal(ctx.pendingWrites.length, 0);
});

test("confirm 档：挂起写入只算待审，不重复计入变更审查；采纳转入审查，驳回不留痕", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const call = ctx.store.logToolCall({
    time: new Date().toISOString(), tool: "POST /note", agent: "qoder", path: "notes/a.md",
  });
  const meta = ctx.api.callMeta("POST /note", "qoder", call);
  const held = (await ctx.api.writeNote("notes/a.md", "内容", "create", false, meta)) as HoldResult;
  assert.equal(call.held, true);
  assert.equal(call.pendingId, ctx.pendingWrites[0].id);
  assert.equal(pendingReviewChanges(ctx.store.data.toolCalls, {}).length, 0, "挂起期间不进变更审查");
  assert.equal(reviewBadgeCount({ drafts: 0, changes: 0, pendingWrites: 1 }), 1, "同一次写入只计 1");

  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.equal(ctx.store.data.toolCalls.length, 1);
  assert.equal(ctx.store.data.toolCalls[0].held, undefined, "采纳后解除挂起");
  assert.deepEqual(
    pendingReviewChanges(ctx.store.data.toolCalls, {}).map((item) => item.path),
    ["notes/a.md"],
    "采纳后转入变更审查，保留回滚入口"
  );

  const call2 = ctx.store.logToolCall({
    time: new Date().toISOString(), tool: "POST /note", agent: "qoder", path: "notes/b.md",
  });
  const meta2 = ctx.api.callMeta("POST /note", "qoder", call2);
  const rejected = (await ctx.api.writeNote("notes/b.md", "x", "create", false, meta2)) as HoldResult;
  ctx.api.rejectPendingWrite(pendingIdOf(rejected));
  assert.equal(
    ctx.store.data.toolCalls.some((item: Record<string, any>) => item.path === "notes/b.md"),
    false,
    "驳回后移除挂起调用，不留幽灵行"
  );
  assert.equal(pendingReviewChanges(ctx.store.data.toolCalls, {}).length, 1);
});

test("stampAgentProvenance：补登记来源；已有 source 不覆盖；幂等", () => {
  const stamped = stampAgentProvenance("# 标题\n正文", "qoder", "2026-11-21");
  assert.match(stamped, /^---\n/);
  assert.match(stamped, /source: "agent"/);
  assert.match(stamped, /sediment_status: "draft"/);
  assert.match(stamped, /agent: "qoder"/);
  assert.ok(stamped.includes("# 标题\n正文"));
  assert.equal(stampAgentProvenance(stamped, "other", "2026-11-22"), stamped, "幂等");
  const human = "---\nsource: human\n---\nbody";
  assert.equal(stampAgentProvenance(human, "qoder", "2026-11-21"), human, "已有 source 不覆盖");
  const unclosed = "---\n正文";
  assert.equal(stampAgentProvenance(unclosed, "qoder", "2026-11-21"), unclosed, "未闭合 frontmatter 不抛错、不 stamp");
});

test("writeNote：知识目录内新建自动登记来源，预览即含 frontmatter；目录外不 stamp", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", knowledgeFolder: "knowledge" });
  const held = (await ctx.api.writeNote("knowledge/技术/x.md", "# 标题\n正文", "create")) as HoldResult;
  pendingIdOf(held);
  assert.match(ctx.pendingWrites[0].after, /source: "agent"/, "挂起预览就应看到登记属性");
  await ctx.api.approvePendingWrite(ctx.pendingWrites[0].id);
  assert.match(ctx.files.get("knowledge/技术/x.md") ?? "", /sediment_status: "draft"/);

  const plain = (await ctx.api.writeNote("notes/y.md", "纯文本", "create")) as HoldResult;
  pendingIdOf(plain);
  assert.equal(ctx.pendingWrites[0].after, "纯文本", "知识目录外不 stamp");
});

test("writeNote：auto 档知识目录直写也带来源属性", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", knowledgeFolder: "knowledge" });
  await ctx.api.writeNote("knowledge/项目/z.md", "内容", "create");
  assert.match(ctx.files.get("knowledge/项目/z.md") ?? "", /source: "agent"/);
});

test("approvePendingWrite：决定里的 afterHash 取实际落盘内容，不用截断预览", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/big.md": "锚点\n" });
  const big = "长".repeat(300_000);
  // write_note 的 after 是重放载荷、本就不截断；这里用 patch 走「预览截断 + 按 args 重放」的口径。
  const held = (await ctx.api.patchNote({ path: "notes/big.md", find: "锚点", content: big })) as HoldResult;
  assert.ok(ctx.pendingWrites[0].after.length < big.length, "超过上限的预览应被截断");
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  const decision = ctx.store.data.writeDecisions.at(-1);
  assert.ok(decision, "采纳后必须留下审批决定");
  assert.equal(decision.afterHash, contentHash(ctx.files.get("notes/big.md") ?? ""));
});

test("approvePendingWrite：采纳决定带上重放时生成的快照 id，时间线可回看", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", enableAuditSnapshot: false }, { "notes/a.md": "line1\n" });
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "LINE-A" })) as HoldResult;
  const id = pendingIdOf(held);
  // 重放时的备份由本测试登记，等价于开启审计快照后的真实行为。
  ctx.api.backupNote = (path: string) => {
    const snapshotId = `snap-${path}`;
    ctx.store.addSnapshot({ id: snapshotId, path, time: new Date().toISOString(), tool: "patch_note", agent: "agent" });
    return snapshotId;
  };
  await ctx.api.approvePendingWrite(id);
  assert.equal(ctx.files.get("notes/a.md"), "LINE-A\n");
  const decisions = (ctx.store as unknown as { data: { writeDecisions: Array<{ snapshotId?: string }> } }).data.writeDecisions;
  assert.equal(decisions[0]?.snapshotId, "snap-notes/a.md", "采纳决定必须挂上本次重放生成的快照");
});

test("approvePendingWrite：重放未产生新快照时不挂历史快照 id", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", enableAuditSnapshot: false }, { "notes/a.md": "line1\n" });
  ctx.store.addSnapshot({ id: "old-snap", path: "notes/a.md", time: "2026-01-01T00:00:00.000Z", tool: "patch_note", agent: "agent" });
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "LINE-A" })) as HoldResult;
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  const decisions = (ctx.store as unknown as { data: { writeDecisions: Array<{ snapshotId?: string }> } }).data.writeDecisions;
  assert.equal(decisions[0]?.snapshotId, undefined, "本次没建快照就不能挂旧快照");
});

test("confirm 档：patchNote 挂起并保留 before/after 预览，采纳后写入", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "line1\nline2\n" });
  const res = (await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "LINE-A" })) as HoldResult & {
    diffSummary?: unknown;
  };
  const id = pendingIdOf(res);
  assert.equal(ctx.files.get("notes/a.md"), "line1\nline2\n", "挂起期间原文不动");
  assert.equal(ctx.pendingWrites[0].before, "line1\nline2\n");
  assert.equal(ctx.pendingWrites[0].after, "LINE-A\nline2\n");
  assert.ok(res.diffSummary, "返回值仍带 diffSummary 等旧字段");

  await ctx.api.approvePendingWrite(id);
  assert.equal(ctx.files.get("notes/a.md"), "LINE-A\nline2\n");

  // dryRun 不挂起：它本来就不落盘。
  const dry = (await ctx.api.patchNote({ path: "notes/a.md", find: "LINE-A", content: "z", dryRun: true })) as HoldResult;
  assert.equal(dry.pending, undefined);
  assert.equal(ctx.pendingWrites.length, 0);
});

test("confirm 档：同源多条 patch 驳回其中一条，其余仍可用且原文不变", async () => {
  const original = "line1\nline2\nline3\n";
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": original });
  const p1 = await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "ONE" }) as HoldResult;
  const p2 = await ctx.api.patchNote({ path: "notes/a.md", find: "line2", content: "TWO" }) as HoldResult;
  const p3 = await ctx.api.patchNote({ path: "notes/a.md", find: "line3", content: "THREE" }) as HoldResult;
  assert.equal(ctx.pendingWrites.length, 3);
  const id2 = pendingIdOf(p2);

  ctx.api.rejectPendingWrite(id2);

  // 驳回不落盘，原文保持；其余两条仍在待审且基线未变。
  assert.equal(ctx.files.get("notes/a.md"), original, "驳回不写文件");
  assert.equal(ctx.pendingWrites.length, 2, "只移除被驳回的那一条");
  assert.ok(!ctx.pendingWrites.some((p) => p.id === id2));
  const originalHash = ctx.pendingWrites[0].beforeHash;
  assert.ok(ctx.pendingWrites.every((p) => p.beforeHash === originalHash), "其余项基线仍是原文，未被驳回影响");
  const decisions = (ctx.store as unknown as { data: { writeDecisions: Array<{ id: string; decision: string }> } }).data.writeDecisions;
  assert.ok(decisions.some((d) => d.id.includes(id2) && d.decision === "rejected"), "驳回决定留痕");

  // 剩余两条仍可依次采纳，结果正确叠加。
  await ctx.api.approvePendingWrite(pendingIdOf(p1));
  await ctx.api.approvePendingWrite(pendingIdOf(p3));
  assert.equal(ctx.files.get("notes/a.md"), "ONE\nline2\nTHREE\n", "剩余两条按原请求落盘，互不影响");
  assert.equal(ctx.pendingWrites.length, 0);
});

test("confirm 档：批量采纳同源 3 条 patch 后无 stale 残留、按序叠加", async () => {
  const original = "line1\nline2\nline3\n";
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": original });
  const p1 = await ctx.api.patchNote({ path: "notes/a.md", find: "line1", content: "ONE" }) as HoldResult;
  const p2 = await ctx.api.patchNote({ path: "notes/a.md", find: "line2", content: "TWO" }) as HoldResult;
  const p3 = await ctx.api.patchNote({ path: "notes/a.md", find: "line3", content: "THREE" }) as HoldResult;
  const ids = [pendingIdOf(p1), pendingIdOf(p2), pendingIdOf(p3)];
  const result = await ctx.api.approvePendingBatch(ids);

  assert.equal(result.approved.length, 3, "三条全部采纳成功");
  assert.equal(result.failed.length, 0);
  assert.equal(ctx.pendingWrites.length, 0, "无幽灵待审残留");
  assert.ok(!ctx.pendingWrites.some((p: { stale?: boolean }) => p.stale), "没有误标 stale 的项");
  assert.equal(ctx.files.get("notes/a.md"), "ONE\nTWO\nTHREE\n", "按序叠加，互不覆盖");
});

test("confirm 档：只读路径（read/list/search/context）不受挂起影响", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "内容甲" });
  const read = await ctx.api.readNote("notes/a.md");
  assert.equal(read.content, "内容甲");
  assert.equal(ctx.api.listNotes("", 10).length, 1);
  const hits = await ctx.api.searchNotes("内容");
  assert.equal(hits.length, 1);
  const tasks = await ctx.api.listTasks("all");
  assert.ok(Array.isArray(tasks));
  assert.equal(ctx.pendingWrites.length, 0, "读操作一律不挂起");
});

test("工作模式四档矩阵：readonly 拒写 / draft 直写草稿 / confirm 挂起 / auto 直写", async () => {
  // 各档开关取 settings-tab onChange 的真实组合
  const flags = {
    readonly: { agentAllowRead: true, agentAllowCreate: false, agentAllowPatch: false, agentAllowOverwrite: false },
    draft: { agentAllowRead: true, agentAllowCreate: true, agentAllowPatch: false, agentAllowOverwrite: false },
    confirm: { agentAllowRead: true, agentAllowCreate: true, agentAllowPatch: true, agentAllowOverwrite: true },
    auto: { agentAllowRead: true, agentAllowCreate: true, agentAllowPatch: true, agentAllowOverwrite: true },
  } as const;

  const ro = fakeConfirmPlugin({ agentWorkMode: "readonly", ...flags.readonly });
  await assert.rejects(ro.api.writeNote("a.md", "x"), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && /readonly 模式拒绝写入/.test(e.message);
  });
  assert.equal(ro.files.size, 0);
  assert.equal(ro.api.listNotes("", 10).length, 0, "只读档读取不受影响");

  const draft = fakeConfirmPlugin({ agentWorkMode: "draft", ...flags.draft });
  const draftPath = `${DEFAULT_SETTINGS.knowledgeFolder}/d.md`;
  const draftRes = (await draft.api.writeNote(draftPath, "草稿")) as HoldResult;
  assert.equal(draftRes.pending, undefined, "draft 档写入直接落盘（草稿流），不挂起");
  // 知识目录内的新建笔记会自动补登记来源 frontmatter（任务 6），正文仍原样落盘。
  const draftDoc = draft.files.get(draftPath) ?? "";
  assert.match(draftDoc, /source: "agent"/);
  assert.ok(draftDoc.endsWith("草稿"), "正文不得被 stamp 改动");
  await assert.rejects(draft.api.patchNote({ path: draftPath, find: "草稿", content: "y" }), (error) => asApiError(error).code === "OPERATION_DENIED");

  const confirm = fakeConfirmPlugin({ agentWorkMode: "confirm", ...flags.confirm });
  const heldRes = (await confirm.api.writeNote("b.md", "x")) as HoldResult;
  assert.ok(heldRes.pending);
  assert.equal(confirm.files.has("b.md"), false);

  const auto = fakeConfirmPlugin({ agentWorkMode: "auto", ...flags.auto });
  const autoRes = (await auto.api.writeNote("c.md", "x")) as HoldResult;
  assert.equal(autoRes.pending, undefined);
  assert.equal(auto.files.get("c.md"), "x");
  assert.equal(auto.pendingWrites.length, 0, "auto 档不产生挂起项");
});

test("confirm 档：速记 / 工作日志 / 勾选待办挂起，采纳走真实落盘函数", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "daily/2020-01-01.md": "- [ ] 写测试\n" });

  const memoRes = (await ctx.api.addMemo("灵感一条", ["idea"])) as HoldResult;
  const memoId = pendingIdOf(memoRes);
  assert.equal(ctx.store.data.memos.length, 0, "挂起期间速记不入库");
  assert.equal(ctx.pendingWrites.find((r) => r.tool === "add_memo")?.path, dailyNotePath(ctx.store.settings, new Date()));

  const logRes = (await ctx.api.recordWorkLog({ task: "t", summary: "s" })) as HoldResult;
  const logId = pendingIdOf(logRes);
  const logPath = `Sediment/agent-logs/${dateKey(new Date())}.md`;
  assert.equal(ctx.files.has(logPath), false, "挂起期间不建工作日志");
  assert.ok(String(ctx.pendingWrites.find((r) => r.tool === "record_work_log")?.after).includes("**完成了什么**"));

  const completeRes = (await ctx.api.completeTask("daily/2020-01-01.md", 1)) as HoldResult;
  const completeId = pendingIdOf(completeRes);
  const completeRec = ctx.pendingWrites.find((r) => r.tool === "complete_task");
  assert.equal(completeRec?.before, "- [ ] 写测试\n");
  assert.equal(completeRec?.after, "- [x] 写测试\n", "预览与 TaskManager.complete 共用 toggleCheckboxLine");

  await ctx.api.approvePendingWrite(completeId);
  assert.equal(ctx.files.get("daily/2020-01-01.md"), "- [x] 写测试\n");
  await ctx.api.approvePendingWrite(memoId);
  assert.equal(ctx.store.data.memos.length, 1);
  await ctx.api.approvePendingWrite(logId);
  assert.ok(String(ctx.files.get(logPath)).includes("**完成了什么**"));
  assert.equal(ctx.pendingWrites.length, 0);
});

test("confirm 档：delegateTask 挂起不落盘，采纳走 memo 重放；bypass 面直接生效；readonly 拒、auto 不受影响", async () => {
  const taskFile = { "notes/a.md": "- [ ] 交给agent #task\n- [ ] 别的\n" };

  // confirm：挂起为 memo 同款待审项，不落盘
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, taskFile);
  const held = (await ctx.api.delegateTask("notes/a.md", 1)) as HoldResult;
  const id = pendingIdOf(held);
  assert.equal(ctx.store.data.memos.length, 0, "挂起期间不得创建 Agent 任务");
  assert.equal(ctx.pendingWrites.length, 1);
  const rec = ctx.pendingWrites[0];
  assert.equal(rec.tool, "delegate_task");
  assert.equal(rec.request.kind, "memo", "kind 复用 memo，采纳走 addMemo 真实落盘");
  assert.equal(rec.path, dailyNotePath(ctx.store.settings, new Date()));
  assert.ok(String(rec.after).includes("交给agent"));
  assert.ok(String(rec.after).includes("#to-agent"));

  await ctx.api.approvePendingWrite(id);
  assert.equal(ctx.store.data.memos.length, 1);
  assert.deepEqual(ctx.store.data.memos[0].tags, ["to-agent"]);
  assert.equal(ctx.pendingWrites.length, 0);

  // 人用看板调用面：bypassConfirm=true 直接生效，不产生挂起项
  await ctx.api.delegateTask("notes/a.md", 2, true);
  assert.equal(ctx.store.data.memos.length, 2);
  assert.equal(ctx.pendingWrites.length, 0, "bypass 面不挂起");

  // readonly：delegate 内部写日记，必须被写权限门禁拒绝
  const ro = fakeConfirmPlugin({
    agentWorkMode: "readonly",
    agentAllowRead: true,
    agentAllowCreate: false,
    agentAllowPatch: false,
    agentAllowOverwrite: false,
  }, taskFile);
  await assert.rejects(ro.api.delegateTask("notes/a.md", 1), (error) => {
    const e = asApiError(error);
    return e.code === "OPERATION_DENIED" && /readonly 模式拒绝写入/.test(e.message);
  });
  assert.equal(ro.store.data.memos.length, 0);
  assert.equal(ro.pendingWrites.length, 0, "被拒的越权写不得转挂起");

  // auto：直接落盘，不受影响
  const auto = fakeConfirmPlugin({ agentWorkMode: "auto" }, taskFile);
  const res = (await auto.api.delegateTask("notes/a.md", 1)) as HoldResult & { id?: string };
  assert.equal(res.pending, undefined);
  assert.ok(res.id);
  assert.equal(auto.store.data.memos.length, 1);
  assert.equal(auto.pendingWrites.length, 0);
});

test("pendingWrites：旧 data.json 缺字段默认空数组，往返保存不丢", async () => {
  // 迁移兼容：缺字段 → 空数组
  let saved: Record<string, any> | null = null;
  const plugin1 = {
    loadData: async () => ({ version: 1 }),
    saveData: async (data: Record<string, any>) => {
      saved = JSON.parse(JSON.stringify(data));
    },
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store1 = new Store(plugin1);
  store1.scheduleSave = () => {};
  await store1.load();
  assert.deepEqual(store1.data.pendingWrites, []);

  const record = {
    id: "pw-1", time: "2026-11-20T00:00:00.000Z", tool: "write_note", agent: "qoder",
    path: "notes/a.md", request: { kind: "write_note", args: { path: "notes/a.md", content: "x", mode: "create" } },
    before: "", after: "x",
  };
  store1.addPendingWrite({ ...record });
  assert.equal(store1.data.pendingWrites.length, 1);
  await store1.save();
  assert.ok(saved);
  assert.deepEqual((saved as Record<string, any>).pendingWrites, [record]);

  // 往返：重启加载后挂起项保留（设计意图：跨重启待审），坏条目被过滤
  const plugin2 = {
    loadData: async () => ({
      version: 1,
      pendingWrites: [
        "坏数据",
        { id: "pw-no-request", time: "t", tool: "x", agent: "a", path: "p.md", before: "", after: "" },
        record,
      ],
    }),
    saveData: async () => {},
  } as unknown as ConstructorParameters<typeof Store>[0];
  const store2 = new Store(plugin2);
  store2.scheduleSave = () => {};
  await store2.load();
  assert.equal(store2.data.pendingWrites.length, 1, "非对象与缺 request.kind 的畸形条目都要被过滤");
  assert.equal(store2.data.pendingWrites[0].id, "pw-1");
  assert.equal(store2.removePendingWrite("pw-1")?.path, "notes/a.md");
  assert.equal(store2.data.pendingWrites.length, 0);
});

test("移交项 2：dailyNotePath 统一三处路径口径", () => {
  assert.equal(dailyNotePath({ dailyNoteFolder: "/daily/", dailyNoteFormat: "YYYY-MM-DD" }, new Date(2026, 0, 5)), "daily/2026-01-05.md");
  assert.equal(dailyNotePath({ dailyNoteFolder: "", dailyNoteFormat: "YYYY年MM月DD日" }, new Date(2026, 10, 19)), "2026年11月19日.md");
  assert.equal(dailyNotePath({ dailyNoteFolder: "d", dailyNoteFormat: "" }, new Date(2026, 0, 5)), "d/2026-01-05.md", "空格式回退 YYYY-MM-DD");
  assert.equal(dailyNotePath({ dailyNoteFolder: "daily", dailyNoteFormat: "YYYY/MM/DD" }, new Date(2026, 0, 5)), "daily/2026/01/05.md");
});

test("TaskManager.listGrouped：一次全库扫描同时给出今日/遗留/Agent 三组", async () => {
  const today = dateKey(new Date());
  const ctx = fakeConfirmPlugin({}, {
    [`Sediment/daily/${today}.md`]: "- [ ] 今日\n- [x] 已完成\n",
    "Sediment/daily/2020-01-01.md": "- [ ] 遗留\n",
  });
  ctx.plugin.app.vault.cachedRead = async (f: { path: string }) => {
    (ctx.plugin as any).reads = ((ctx.plugin as any).reads ?? 0) + 1;
    return (ctx.files as Map<string, string>).get(f.path) ?? "";
  };
  ctx.store.data.memos.push({
    id: "m1", date: today, time: "10:00", text: "委派任务", tags: ["to-agent"], converted: false,
  });
  const groups = await ctx.tasks.listGrouped();
  assert.deepEqual(groups.today.map((t) => t.text), ["今日"], "今日组在数据层过滤已完成项");
  assert.deepEqual(groups.overdue.map((t) => t.text), ["遗留"]);
  assert.deepEqual(groups.unscheduled, []);
  assert.deepEqual(groups.agent.map((t) => t.text), ["委派任务"]);
  assert.equal((ctx.plugin as any).reads, 2, "两篇笔记各只读一次，而不是三次全库扫描");
});

test("待办：无日期的 #task 进「未安排」而非按文件创建时间逾期", async () => {
  const ctx = fakeConfirmPlugin({}, { "项目/甲.md": "#task\n- [ ] 项目待办\n" });
  const groups = await ctx.tasks.listGrouped();
  assert.deepEqual(groups.overdue, []);
  assert.deepEqual(groups.unscheduled.map((t) => t.text), ["项目待办"]);
  assert.equal(groups.unscheduled[0].undated, true);
});

test("任务：行号漂移与非法行号不得误勾或假成功", async () => {
  const ctx = fakeConfirmPlugin({}, { "daily/2026-11-30.md": "- [ ] 甲\n- [ ] 乙\n" });
  const file = ctx.plugin.app.vault.getAbstractFileByPath("daily/2026-11-30.md") as any;
  const original = "- [ ] 甲\n- [ ] 乙\n";
  ctx.plugin.app.vault.cachedRead = async () => original;
  ctx.plugin.app.vault.read = async () => original;
  let current = original;
  ctx.plugin.app.vault.process = async (_f: unknown, fn: (data: string) => string) => {
    current = fn(current);
    return current;
  };
  await assert.rejects(() => ctx.tasks.complete("daily/2026-11-30.md", 2, "甲"), /列表已变化/);
  assert.equal(current, original, "复验失败时原文不变");
  await assert.rejects(() => ctx.tasks.complete("daily/2026-11-30.md", 0), /行号必须为正整数/);
  await ctx.tasks.complete("daily/2026-11-30.md", 1, "甲");
  assert.match(current, /- \[x\] 甲/);
  assert.ok(file);
});

test("多待办：最后一个子项完成时父项自动勾选，无需再点一次", async () => {
  const md = "- [ ] 功能A\n\t- [ ] 设计\n\t- [ ] 实现\n";
  const ctx = fakeConfirmPlugin({}, { "daily/2026-11-30.md": md });
  let current = md;
  ctx.plugin.app.vault.process = async (_f: unknown, fn: (data: string) => string) => {
    current = fn(current);
    return current;
  };
  const first = await ctx.tasks.complete("daily/2026-11-30.md", 2, "设计");
  assert.deepEqual(first.parentLines, [], "还有子项未完成时不勾父项");
  assert.match(current, /- \[ \] 功能A/);
  const last = await ctx.tasks.complete("daily/2026-11-30.md", 3, "实现");
  assert.deepEqual(last.parentLines, [1], "最后一个子项完成时返回父项行号");
  assert.match(current, /- \[x\] 功能A/);
});

test("多待办：三级清单逐级向上自动勾选", async () => {
  const md = "- [ ] 顶层\n\t- [ ] 子\n\t\t- [ ] 孙\n";
  const ctx = fakeConfirmPlugin({}, { "daily/2026-11-30.md": md });
  let current = md;
  ctx.plugin.app.vault.process = async (_f: unknown, fn: (data: string) => string) => {
    current = fn(current);
    return current;
  };
  const result = await ctx.tasks.complete("daily/2026-11-30.md", 3, "孙");
  assert.deepEqual(result.parentLines, [2, 1], "子项和顶层都应自动勾选");
  assert.match(current, /- \[x\] 顶层/);
  assert.match(current, /- \[x\] 子/);
});

test("待办扫描：同一文件被重复列举时不产生重复任务行", async () => {
  const today = dateKey(new Date());
  const path = `Sediment/daily/${today}.md`;
  const ctx = fakeConfirmPlugin({}, { [path]: "- [ ] 13:00 · L4打标信息补充\n" });
  const original = ctx.plugin.app.vault.getMarkdownFiles;
  ctx.plugin.app.vault.getMarkdownFiles = () => [...original(), ...original()];
  const groups = await ctx.tasks.listGrouped();
  assert.deepEqual(groups.today.map((item) => item.line), [1]);
});

test("待办来源：只扫日记与 #task 笔记，模板和知识笔记验收清单不进入待办", async () => {
  const today = dateKey(new Date());
  const ctx = fakeConfirmPlugin({}, {
    [`Sediment/daily/${today}.md`]: "- [ ] 日记待办\n",
    "Templates/知识笔记模板.md": "#task\n- [ ] 模板占位\n",
    "Sediment/knowledge/灵感/旧片.md": "---\ntype: knowledge\n---\n- [ ] 验收项\n",
    "Sediment/knowledge/灵感/新片.md": "---\ntype: knowledge\n---\n#task\n- [ ] 显式任务\n",
    "项目/甲.md": "#task\n- [ ] 项目待办\n",
  });

  const all = await ctx.tasks.list("all");
  assert.deepEqual(
    all.map((item) => item.text),
    ["日记待办", "显式任务", "项目待办"],
    "日记默认纳入；知识笔记只有 #task 才纳入；模板永远不纳入"
  );
  assert.ok(!all.some((item) => item.text === "验收项"), "知识笔记里的验收清单不得混入待办");
  assert.ok(!all.some((item) => item.text === "模板占位"), "模板占位复选框不得混入待办");

  const todayTasks = await ctx.tasks.list("today");
  assert.deepEqual(todayTasks.map((item) => item.text), ["日记待办"]);
});

test("移交项 1：越权目录待办不进入 Agent listTasks / snapshotTasks，人用 UI 不过滤", async () => {
  const files = {
    "Sediment/daily/2020-01-01.md": "- [ ] 公开待办\n",
    "私有/2020-01-01.md": "#task\n- [ ] 私密待办\n",
  };
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", deniedFolders: "私有" }, files);

  const human = await ctx.tasks.list("overdue");
  assert.ok(human.some((item) => item.text === "私密待办"), "人用 UI 调用面保持不过滤");

  const agent = await ctx.api.listTasks("overdue");
  assert.ok(agent.some((item) => item.text === "公开待办"));
  assert.ok(!agent.some((item) => item.text === "私密待办"), "黑名单目录待办不得泄露给 Agent");

  const res = (await ctx.api.snapshotTasks()) as HoldResult & { count: number };
  assert.equal(res.count, 1);
  const dailyPath = dailyNotePath(ctx.store.settings, new Date());
  const written = ctx.files.get(dailyPath) ?? "";
  assert.ok(written.includes("公开待办"));
  assert.ok(!written.includes("私密待办"), "snapshot 源侧同样过滤");
});

test("confirm 档：snapshotTasks 预览同样只数可访问待办", async () => {
  const files = {
    "Sediment/daily/2020-01-01.md": "- [ ] 公开待办\n",
    "私有/2020-01-01.md": "#task\n- [ ] 私密待办\n",
  };
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", deniedFolders: "私有" }, files);
  const res = (await ctx.api.snapshotTasks()) as HoldResult;
  const id = pendingIdOf(res);
  assert.match(String(ctx.pendingWrites[0].after), /将 1 条遗留待办写入/, "挂起预览不含越权待办");
  assert.ok(!String(ctx.pendingWrites[0].after).includes("私密待办"));
  await ctx.api.approvePendingWrite(id);
  const written = ctx.files.get(dailyNotePath(ctx.store.settings, new Date())) ?? "";
  assert.ok(written.includes("公开待办"));
  assert.ok(!written.includes("私密待办"));
});

test("patch：updateFrontmatter 用 ApiError 返回 NOT_FOUND / VERSION_CONFLICT", async () => {
  const { vault } = memoryVault({ "notes/a.md": "---\ntitle: old\n---\nbody\n" });
  const { api } = fakeAgentPlugin({}, {
    plugin: { app: { vault, metadataCache: { getFileCache: () => undefined, resolvedLinks: {} } } },
  });
  await assert.rejects(api.updateFrontmatter("notes/missing.md", { a: 1 }), (error) => {
    const e = asApiError(error);
    return e.code === "NOT_FOUND" && e.status === 404;
  });
  await assert.rejects(api.updateFrontmatter("notes/a.md", { a: 1 }, "deadbeef"), (error) => {
    const e = asApiError(error);
    return e.code === "VERSION_CONFLICT" && e.status === 409;
  });
});

// ---------------------------------------------------------------------------
// 读接口权限门禁（读开关 + 路径黑/白名单）
// ---------------------------------------------------------------------------

test("读门禁：关闭「允许读取」后所有读接口一律 OPERATION_DENIED/403", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", agentAllowRead: false }, { "notes/a.md": "内容" });
  const expectDenied = (name: string) => (error: unknown) => {
    const e = asApiError(error);
    assert.equal(e.code, "OPERATION_DENIED", `${name} 应为 OPERATION_DENIED`);
    assert.equal(e.status, 403, `${name} 应为 403`);
    return true;
  };
  const sync: Array<[string, () => unknown]> = [
    ["getStats", () => ctx.api.getStats(7)],
    ["getToday", () => ctx.api.getToday()],
    ["getActiveContext", () => ctx.api.getActiveContext()],
    ["getToolActivity", () => ctx.api.getToolActivity()],
    ["getChangeTimeline", () => ctx.api.getChangeTimeline(10)],
    ["getCategories", () => ctx.api.getCategories()],
    ["getPomodoro", () => ctx.api.getPomodoro()],
    ["getMemos", () => ctx.api.getMemos(5)],
    ["getBacklog", () => ctx.api.getBacklog()],
    ["listWorkLogs", () => ctx.api.listWorkLogs(7)],
    ["getDailyContext", () => ctx.api.getDailyContext(7)],
    ["generateWeeklyReview", () => ctx.api.generateWeeklyReview()],
    ["getAgentChanges", () => ctx.api.getAgentChanges(5)],
    ["listNotes", () => ctx.api.listNotes("", 10)],
    ["getGraphNeighbors", () => ctx.api.getGraphNeighbors("notes/a.md")],
  ];
  const asyncCalls: Array<[string, () => Promise<unknown>]> = [
    ["semanticSearch", () => ctx.api.semanticSearch("x", 5)],
    ["searchNotes", () => ctx.api.searchNotes("内容", 5)],
    ["readNote", () => ctx.api.readNote("notes/a.md")],
    ["getNoteMetadata", () => ctx.api.getNoteMetadata("notes/a.md")],
    ["listTasks", () => ctx.api.listTasks("all")],
  ];
  for (const [name, call] of sync) {
    assert.throws(call, expectDenied(name), `${name} 在读开关关闭时必须 403`);
  }
  for (const [name, call] of asyncCalls) {
    await assert.rejects(call, expectDenied(name), `${name} 在读开关关闭时必须 403`);
  }
});

test("读门禁：白名单模式下列表类过滤越权条目，单资源类 403，已允许路径行为不变", async () => {
  const files = { "知识/a.md": "公开内容", "私有/b.md": "私密内容" };
  const ctx = fakeConfirmPlugin({
    agentWorkMode: "auto",
    agentAccessMode: "allowlist",
    agentAllowedFolders: "知识",
    deniedFolders: "私有",
  }, files);
  const today = dateKey(new Date());
  ctx.store.data.memos.push(
    { id: "m1", date: today, time: "09:00", text: "公开速记", tags: [], converted: false },
    {
      id: "m2", date: today, time: "09:01", text: "私密速记", tags: [], converted: false,
      sourcePath: "私有/b.md", sourceLine: 1,
    },
  );
  ctx.store.data.workLogs.push(
    {
      id: "w1", date: today, time: "09:00", agent: "a", task: "公开任务", summary: "s",
      decisions: "", learnings: "", openQuestions: "", tags: [], files: ["知识/a.md"],
    },
    {
      id: "w2", date: today, time: "09:01", agent: "a", task: "私密任务", summary: "s",
      decisions: "", learnings: "", openQuestions: "", tags: [], files: ["私有/b.md"],
    },
  );
  const stamp = new Date().toISOString();
  ctx.store.data.snapshots.push(
    { id: "s1", path: "知识/a.md", time: stamp, tool: "write_note", agent: "a" },
    { id: "s2", path: "私有/b.md", time: stamp, tool: "write_note", agent: "a" },
  );
  ctx.store.data.toolCalls.push(
    { time: stamp, tool: "POST /note", agent: "a", path: "知识/a.md" },
    { time: stamp, tool: "POST /note", agent: "a", path: "私有/b.md" },
  );

  // 列表 / 聚合类：过滤掉越权条目，而不是整体 403。
  assert.deepEqual(ctx.api.listNotes("", 50).map((item) => item.path), ["知识/a.md"]);
  assert.deepEqual(ctx.api.getMemos(50).map((memo) => memo.id), ["m1"]);
  assert.deepEqual(ctx.api.listWorkLogs(7).map((log) => log.id), ["w1"]);
  assert.deepEqual(ctx.api.getAgentChanges(50).map((item) => item.id), ["s1"]);
  assert.deepEqual(
    ctx.api.getToolActivity().recent.map((item) => item.path),
    ["知识/a.md"],
    "调用流水的 recent 不得暴露越权路径"
  );
  const timeline = ctx.api.getChangeTimeline(100);
  assert.ok(timeline.length > 0, "时间线仍应返回允许的条目");
  assert.ok(timeline.every((event) => !event.path.includes("私有")), "时间线不得出现越权路径");
  const daily = ctx.api.getDailyContext(7);
  assert.deepEqual(daily.notes.map((item) => item.path), ["知识/a.md"]);
  assert.deepEqual(daily.memos.map((memo) => memo.id), ["m1"]);
  assert.deepEqual(daily.workLogs.map((log) => log.id), ["w1"]);
  assert.deepEqual(daily.agentTasks.map((memo) => memo.id), [], "越权来源的 Agent 任务不得暴露");

  // 单资源类：越权 403。
  for (const call of [
    () => ctx.api.readNote("私有/b.md"),
    () => ctx.api.getNoteMetadata("私有/b.md"),
  ]) {
    await assert.rejects(call, (error) => {
      const e = asApiError(error);
      return e.code === "FORBIDDEN" && e.status === 403;
    });
  }
  assert.throws(() => ctx.api.getGraphNeighbors("私有/b.md"), (error) => {
    const e = asApiError(error);
    return e.code === "FORBIDDEN" && e.status === 403;
  });

  // 防回归：已允许的路径行为不变。
  const allowed = await ctx.api.readNote("知识/a.md");
  assert.equal(allowed.content, "公开内容");
  assert.ok((await ctx.api.searchNotes("公开")).some((hit) => hit.path === "知识/a.md"));
  assert.ok(ctx.api.getToday().date === today);
  assert.equal(typeof ctx.api.getStats(3).length, "number");
  assert.equal(typeof ctx.api.getBacklog().count, "number");
});

test("读门禁：黑名单目录在 allow-all 模式下同样对列表类不可见", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", deniedFolders: "私有" }, {
    "公开/a.md": "公开内容",
    "私有/b.md": "私密内容",
  });
  assert.deepEqual(ctx.api.listNotes("", 50).map((item) => item.path), ["公开/a.md"]);
  const hits = await ctx.api.searchNotes("内容");
  assert.ok(hits.every((hit) => !hit.path.includes("私有")));
  await assert.rejects(ctx.api.readNote("私有/b.md"), (error) => asApiError(error).code === "FORBIDDEN");
});

// ---------------------------------------------------------------------------
// 写入幂等（Idempotency-Key）
// ---------------------------------------------------------------------------

test("幂等存储：同 scope 复用首次结果、失败不缓存、超窗口后可重放、条目有上限", async () => {
  let now = 1_000;
  const store = new IdempotencyStore({ ttlMs: 1_000, maxEntries: 2, now: () => now });

  assert.equal(store.claim("k1"), null, "首次请求应登记占位并返回 null");
  store.settle("k1", { status: 200, body: "{\"path\":\"a.md\"}" });
  const replay = store.claim("k1");
  assert.ok(replay, "窗口内重放必须命中");
  assert.deepEqual(await replay, { status: 200, body: "{\"path\":\"a.md\"}" });

  // 失败（4xx/5xx）不缓存：允许客户端重试。
  assert.equal(store.claim("k2"), null);
  store.settle("k2", null);
  assert.equal(store.claim("k2"), null, "失败结果不得被复用");

  // 条目上限：登记第 3 个存活条目时淘汰最早登记的条目。
  assert.equal(store.claim("k3"), null);
  store.settle("k3", { status: 200, body: "3" });
  assert.equal(store.claim("k4"), null);
  store.settle("k4", { status: 200, body: "4" });
  assert.equal(store.claim("k1"), null, "超出上限的旧条目应被淘汰");

  // 超窗口：可重新执行。
  now += 5_000;
  assert.equal(store.claim("k3"), null, "超窗口后不得复用旧结果");
});

test("幂等键：同工具 + 同 actor + 同参数同键，任一不同即不同键", () => {
  const a = idempotencyKey("POST /note", "qoder", { path: "a.md", content: "x" });
  const b = idempotencyKey("POST /note", "qoder", { content: "x", path: "a.md" });
  assert.equal(a, b, "参数顺序不影响键");
  assert.notEqual(a, idempotencyKey("POST /note", "other", { path: "a.md", content: "x" }));
  assert.notEqual(a, idempotencyKey("POST /memo", "qoder", { path: "a.md", content: "x" }));
  assert.notEqual(a, idempotencyKey("POST /note", "qoder", { path: "a.md", content: "y" }));
});

/** 起一个真实 AgentServer（走真实 AgentApi），返回 post 助手。 */
async function withAgentServer(
  partial: Partial<SedimentSettings>,
  files: Record<string, string>,
  ttlMs: number,
  body: (ctx: {
    post: (payload: Record<string, unknown>, key?: string, viaBody?: boolean) => Promise<string>;
    ctx: ReturnType<typeof fakeConfirmPlugin>;
    advance: (ms: number) => void;
  }) => Promise<void>
): Promise<void> {
  const port = await freePort();
  let now = Date.now();
  const ctx = fakeConfirmPlugin({
    agentWorkMode: "auto",
    enableAuditSnapshot: false,
    agentServerEnabled: true,
    agentServerPort: port,
    agentServerToken: "unit-token",
    ...partial,
  }, files);
  ctx.plugin.agentApi = ctx.api;
  ctx.plugin.manifest = { version: "1.6.1" };
  const server = new AgentServer(ctx.plugin as never, new IdempotencyStore({ ttlMs, now: () => now }));
  await server.applySettings();
  try {
    const post = (payload: Record<string, unknown>, key?: string, viaBody = false): Promise<string> => {
      const data = viaBody && key ? { ...payload, idempotencyKey: key } : payload;
      const raw = JSON.stringify(data);
      const keyHeader = key && !viaBody ? `Idempotency-Key: ${key}\r\n` : "";
      return rawHttp(
        port,
        `POST /note HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer unit-token\r\nContent-Type: application/json\r\n${keyHeader}Content-Length: ${Buffer.byteLength(raw)}\r\n\r\n${raw}`
      );
    };
    await body({ post, ctx, advance: (ms: number) => { now += ms; } });
  } finally {
    await server.stop();
  }
}

test("MCP stdio → HTTP → 审批、驳回和快照回滚", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-mcp-flow-"));
  try {
    await withAgentServer({ agentWorkMode: "confirm", agentAllowOverwrite: true, enableAuditSnapshot: true },
      { "notes/a.md": "original" }, 60000, async ({ ctx }) => {
        ctx.plugin.app.vault.adapter = { getFullPath: (p: string) => path.join(tmp, p) };
        ctx.plugin.app.vault.configDir = ".obsidian";
        const call = async (name: string, args: Record<string, string>) => {
          const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
          const res = await runBridge(path.resolve("mcp-server/index.mjs"), JSON.stringify(msg) + "\n", {
            ...process.env, SEDIMENT_URL: "http://127.0.0.1:" + ctx.store.settings.agentServerPort, SEDIMENT_TOKEN: "unit-token",
          });
          assert.equal(res.status, 0, res.stderr);
          const reply = JSON.parse(res.stdout) as { result: { isError?: boolean; content: {text: string}[] } };
          assert.ok(!reply.result.isError, res.stdout);
          return reply.result.content[0].text;
        };
        const note = { path: "notes/a.md" };
        assert.match(await call("read_note", note), /original/);
        await call("write_note", { ...note, action: "append", content: "reject-me" });
        const rejected = ctx.pendingWrites[0].id;
        ctx.api.rejectPendingWrite(rejected);
        assert.match(await call("get_pending_status", { id: rejected }), /rejected/);
        assert.equal(ctx.files.get(note.path), "original");
        await call("write_note", { ...note, action: "append", content: "approved-edit" });
        assert.equal(ctx.files.get(note.path), "original");
        await ctx.api.approvePendingWrite(ctx.pendingWrites[0].id);
        assert.match(await call("read_note", note), /approved-edit/);
        await call("manage_changes", { action: "revert", snapshotId: ctx.store.data.snapshots[0].id });
        assert.match(ctx.files.get(note.path) ?? "", /approved-edit/);
        const undo = ctx.pendingWrites[0].id;
        await ctx.api.approvePendingWrite(undo);
        assert.equal(ctx.files.get(note.path), "original");
        assert.match(await call("get_pending_status", { id: undo }), /approved/);
      });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("1.6.5 数据升级后切换三种模式并重载，速记、快照、调用记录和权限保留", async () => {
  const legacy = {
    version: 1,
    settings: { lastSeenVersion: "1.6.5", backupEnabled: false, agentWorkMode: "confirm",
      agentAllowOverwrite: false, agentServerToken: "x".repeat(32), knowledgeFolder: "custom/kb" },
    memos: [{ id: "old", date: "2026-12-01", time: "12:00", text: "旧速记", tags: ["项目"], converted: false }],
    snapshots: [{ id: "s", path: "notes/a.md", time: "2026-12-01T12:00:00Z" }],
    toolCalls: [{ agent: "test", tool: "write", time: "2026-12-01T12:00:00Z", path: "notes/a.md" }],
  };
  const { plugin } = fakePluginWith(fakeVault().vault, legacy);
  const store = new Store(plugin);
  await store.load();
  assert.deepEqual(features(store.settings), FEATURES);
  for (const mode of ["simple", "enhanced", "custom"] as const) {
    store.settings.profile = mode;
    await store.flush();
    const copy = new Store(plugin);
    await copy.load();
    assert.equal(copy.settings.profile, mode);
    assert.equal(copy.settings.agentWorkMode, "confirm");
    assert.equal(copy.settings.agentAllowOverwrite, false);
    assert.equal(copy.settings.knowledgeFolder, "custom/kb");
    assert.equal(copy.settings.agentServerToken, legacy.settings.agentServerToken);
    assert.deepEqual(copy.data.memos, legacy.memos);
    assert.equal(copy.data.snapshots[0].id, "s");
    assert.equal(copy.data.toolCalls[0].path, "notes/a.md");
  }
});

test("profiles: safe new defaults, legacy migration and reversible dependencies", () => {
  const s = normalizeSettings({});
  assert.deepEqual(features(s), []);
  assert.deepEqual(features(normalizeSettings({ lastSeenVersion: "2.0.0" })), FEATURES);
  toggleFeature(s, "agentTasks", true);
  toggleFeature(s, "yearly", true);
  assert.deepEqual(features(s), ["memo", "tasks", "agentTasks", "stats", "insights", "yearly"]);
  toggleFeature(s, "memo", false);
  toggleFeature(s, "stats", false);
  assert.deepEqual(features(s), ["tasks"]);
  const saved = normalizeSettings(s);
  saved.profile = "simple";
  assert.deepEqual(features(saved), []);
  saved.profile = "custom";
  assert.deepEqual(features(saved), ["tasks"]);
});

test("module changes immediately gate HTTP endpoints and tool discovery", async () => {
  await withAgentServer({ profile: "simple" }, {}, 60_000, async ({ ctx }) => {
    const s = ctx.store.settings;
    const tools = async () => {
      const result = await runBridge(path.resolve("mcp-server/index.mjs"),
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
        { ...process.env, SEDIMENT_URL: "http://127.0.0.1:" + s.agentServerPort, SEDIMENT_TOKEN: "unit-token" });
      assert.equal(result.status, 0, result.stderr);
      const reply = JSON.parse(result.stdout) as { result: { tools: { name: string }[] } };
      return reply.result.tools.map(tool => tool.name);
    };
    const simple = await tools();
    assert.equal(simple.length, 11);
    assert.ok(simple.includes("get_pending_status") && !simple.includes("add_memo"));
    const get = (route: string) => rawHttp(s.agentServerPort,
      `GET /${route} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer unit-token\r\n\r\n`);
    assert.match(await get("health"), /"modules":\s*\[\]/);
    assert.match(await get("memos"), /MODULE_DISABLED/);
    assert.match(await get("tasks"), /MODULE_DISABLED/);
    assert.match(await get("pending"), /200 OK/);
    s.profile = "enhanced";
    assert.match(await get("health"), /"memo"/);
    const enhanced = await tools();
    assert.equal(enhanced.length, 15);
    assert.ok(enhanced.includes("add_memo") && enhanced.includes("manage_tasks"));
    assert.match(await get("memos"), /200 OK/);
    assert.match(await get("pomodoro"), /MODULE_DISABLED/);
    toggleFeature(s, "agentTasks", false);
    assert.match(await get("tasks?scope=agent"), /MODULE_DISABLED/);
    const custom = await tools();
    assert.equal(custom.length, 14);
    assert.ok(!custom.includes("get_daily_context") && custom.includes("manage_tasks"));
  });
});

const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

test("HTTP 幂等：同 key 重放只落盘一次；不同 key 各自落盘；无 key 行为不变；超窗口可重放", async () => {
  await withAgentServer({}, { "notes/same.md": "起点\n", "notes/diff.md": "起点\n", "notes/nokey.md": "起点\n", "notes/expire.md": "起点\n" }, 1_000,
    async ({ post, ctx, advance }) => {
      // 同 key 重放：第二次不得再追加。
      const first = await post({ path: "notes/same.md", content: "追加", mode: "append" }, "key-same");
      const second = await post({ path: "notes/same.md", content: "追加", mode: "append" }, "key-same");
      assert.match(first, /^HTTP\/1\.1 200/);
      assert.match(second, /^HTTP\/1\.1 200/);
      assert.equal(countOf(ctx.files.get("notes/same.md") ?? "", "追加"), 1, "同 key 重放只落盘一次");

      // 不同 key：各自落盘。
      await post({ path: "notes/diff.md", content: "追加", mode: "append" }, "key-a");
      await post({ path: "notes/diff.md", content: "追加", mode: "append" }, "key-b");
      assert.equal(countOf(ctx.files.get("notes/diff.md") ?? "", "追加"), 2, "不同 key 各自落盘");

      // 不带 key：行为完全不变。
      await post({ path: "notes/nokey.md", content: "追加", mode: "append" });
      await post({ path: "notes/nokey.md", content: "追加", mode: "append" });
      assert.equal(countOf(ctx.files.get("notes/nokey.md") ?? "", "追加"), 2, "无 key 时每次都落盘");

      // body 字段形式的幂等键同样生效。
      await post({ path: "notes/expire.md", content: "追加", mode: "append" }, "key-body", true);
      await post({ path: "notes/expire.md", content: "追加", mode: "append" }, "key-body", true);
      assert.equal(countOf(ctx.files.get("notes/expire.md") ?? "", "追加"), 1, "body 幂等键同样只落盘一次");

      // 超窗口：可重放。
      advance(5_000);
      await post({ path: "notes/expire.md", content: "追加", mode: "append" }, "key-body", true);
      assert.equal(countOf(ctx.files.get("notes/expire.md") ?? "", "追加"), 2, "超窗口后允许重新落盘");
    });
});

test("HTTP 幂等：confirm 档重复请求复用同一个 pendingId，不重复挂起", async () => {
  await withAgentServer({ agentWorkMode: "confirm" }, {}, 60_000, async ({ post, ctx }) => {
    const first = await post({ path: "notes/p.md", content: "x", mode: "create" }, "key-pending");
    const second = await post({ path: "notes/p.md", content: "x", mode: "create" }, "key-pending");
    assert.match(first, /^HTTP\/1\.1 200/);
    assert.match(second, /^HTTP\/1\.1 200/);
    assert.equal(ctx.pendingWrites.length, 1, "同 key 不得重复挂起");
    const idOf = (raw: string): string => {
      const match = /"pendingId":"([^"]+)"/.exec(raw);
      assert.ok(match, `响应应带 pendingId：${raw}`);
      return match[1];
    };
    assert.equal(idOf(first), idOf(second), "重放必须复用同一个 pendingId");
  });
});

test("HTTP 幂等：失败响应不缓存，同 key 可重试", async () => {
  await withAgentServer({}, { "notes/c.md": "已存在\n" }, 60_000, async ({ post, ctx }) => {
    const conflict = await post({ path: "notes/c.md", content: "x", mode: "create" }, "key-conflict");
    assert.match(conflict, /^HTTP\/1\.1 409/);
    // 失败不缓存：把同 key 的请求换成合法参数应真实执行。
    const retried = await post({ path: "notes/c.md", content: "x", mode: "append" }, "key-conflict");
    assert.match(retried, /^HTTP\/1\.1 200/);
    assert.ok((ctx.files.get("notes/c.md") ?? "").includes("x"), "失败后同 key 应可重试");
  });
});

// ── 第二批修正：审计与回退闭环 / 待审瘦身 / 跨天重放 / process 基线 ──────────

const PREVIEW_LIMIT = 256 * 1024;

/** 临时把全局时钟整体后移若干天，模拟「挂起后跨零点再采纳」。 */
async function withShiftedClock(days: number, run: () => Promise<void>): Promise<void> {
  const RealDate = Date;
  const offset = days * 86_400_000;
  const proxy = new Proxy(RealDate, {
    construct(target, argArray) {
      const args = argArray.length === 0 ? [RealDate.now() + offset] : argArray;
      return Reflect.construct(target, args) as object;
    },
    get(target, prop, receiver) {
      if (prop === "now") return () => RealDate.now() + offset;
      return Reflect.get(target, prop, receiver);
    },
  });
  (globalThis as unknown as { Date: DateConstructor }).Date = proxy;
  try {
    await run();
  } finally {
    (globalThis as unknown as { Date: DateConstructor }).Date = RealDate;
  }
}

test("待审瘦身：before 超长被截断并打标记，采纳仍按原请求重放落盘", async () => {
  const original = `锚点\n${"旧".repeat(PREVIEW_LIMIT + 1000)}`;
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": original });
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "锚点", content: "新" })) as HoldResult;
  const record = ctx.pendingWrites[0];
  assert.ok(record.before.length <= PREVIEW_LIMIT + 64, "before 预览必须截断");
  assert.equal(record.beforeTruncated, true, "截断必须打标记");
  assert.ok(record.beforeHash, "beforeHash 仍按完整原文计算");
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  const landed = ctx.files.get("notes/a.md") ?? "";
  assert.ok(landed.startsWith("新\n"), "截断预览不得影响重放落盘");
  assert.equal(landed, `新\n${"旧".repeat(PREVIEW_LIMIT + 1000)}`, "原文其余部分必须完整保留");
});

test("待审瘦身：write_note 的 after 是重放载荷，不截断且 args 不重复存 content", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const big = "长".repeat(PREVIEW_LIMIT + 1000);
  const held = (await ctx.api.writeNote("notes/big.md", big, "create")) as HoldResult;
  const record = ctx.pendingWrites[0];
  assert.equal(record.after.length, big.length, "write_note 的 after 是重放载荷，不得截断");
  assert.equal(record.afterTruncated, undefined);
  assert.equal(record.request.args.content, undefined, "args 里不得重复存一份 content");
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.equal(ctx.files.get("notes/big.md"), big, "重放从 record.after 取内容，完整落盘");
});

test("待审瘦身：非 write_note 的 after 仍截断并打标记，重放不回归", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "锚点\n" });
  const big = "长".repeat(PREVIEW_LIMIT + 1000);
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "锚点", content: big })) as HoldResult;
  const record = ctx.pendingWrites[0];
  assert.ok(record.after.length <= PREVIEW_LIMIT + 64, "patch 预览仍应截断");
  assert.equal(record.afterTruncated, true);
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.ok((ctx.files.get("notes/a.md") ?? "").includes(big), "重放用 args 里的完整 patch 内容");
});

test("预览截断：超限待审项与审批决定带 previewTruncated 标记；未超限不带", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/a.md": "锚点\n" });
  const big = "长".repeat(PREVIEW_LIMIT + 1000);
  const held = (await ctx.api.patchNote({ path: "notes/a.md", find: "锚点", content: big })) as HoldResult;
  assert.equal(ctx.pendingWrites[0].afterTruncated, true);
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  const decision = ctx.store.data.writeDecisions[0];
  assert.equal(decision.previewTruncated, true, "审批决定必须记录预览被截断");

  const small = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "notes/b.md": "锚点\n" });
  const heldSmall = (await small.api.patchNote({ path: "notes/b.md", find: "锚点", content: "小改动" })) as HoldResult;
  await small.api.approvePendingWrite(pendingIdOf(heldSmall));
  assert.equal(small.store.data.writeDecisions[0].previewTruncated, undefined, "未超限不得带标记");
});

test("条目式写入：目标存在时记 beforeHash、落盘前建快照，可回退到挂起前内容", async () => {
  const original = "---\ndate: 2026-11-21\n---\n- [ ] x\n";
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "Sediment/daily/2026-11-21.md": original });
  const backups: Array<{ path: string; content: string }> = [];
  ctx.api.backupNote = (p: string, c: string) => {
    backups.push({ path: p, content: c });
    const id = `snap-${backups.length}`;
    ctx.store.addSnapshot({ id, path: p, time: new Date().toISOString(), tool: "complete_task", agent: "agent" });
    return id;
  };
  const held = (await ctx.api.completeTask("Sediment/daily/2026-11-21.md", 4)) as HoldResult;
  const record = ctx.pendingWrites[0];
  assert.ok(record.beforeHash, "条目式写入目标存在时也要记 beforeHash");
  assert.equal(record.expectAbsent, false);
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.equal(backups.length, 1, "落盘前必须建快照");
  assert.equal(backups[0].path, "Sediment/daily/2026-11-21.md");
  assert.equal(backups[0].content, original, "快照内容即挂起前内容，可用于回退");
  assert.match(ctx.files.get("Sediment/daily/2026-11-21.md") ?? "", /\[x\] x/);
  assert.equal(ctx.store.data.writeDecisions[0].snapshotId, "snap-1", "决定必须挂上本次快照");
});

test("条目式写入：目标不存在时保留 expectAbsent，不建空快照", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const backups: Array<{ path: string; content: string }> = [];
  ctx.api.backupNote = (p: string, c: string) => {
    backups.push({ path: p, content: c });
    return `snap-${backups.length}`;
  };
  const held = (await ctx.api.addMemo("新建日记里的速记")) as HoldResult;
  const record = ctx.pendingWrites[0];
  assert.equal(record.expectAbsent, true, "目标不存在仍按新建处理");
  assert.equal(record.beforeHash, undefined);
  await ctx.api.approvePendingWrite(pendingIdOf(held));
  assert.equal(backups.length, 0, "新建文件不得产生空快照");
});

test("跨零点采纳：挂起时固化的路径不随重放时间漂移", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { "Sediment/daily/2026-11-21.md": "# 2026-11-21\n\n" });
  const memoHeld = (await ctx.api.addMemo("跨天速记")) as HoldResult;
  const heldPath = ctx.pendingWrites[0].path;
  assert.equal(heldPath, dailyNotePath(ctx.store.settings, new Date()));
  await withShiftedClock(1, async () => {
    await ctx.api.approvePendingWrite(pendingIdOf(memoHeld));
    const nextDay = dailyNotePath(ctx.store.settings, new Date());
    assert.notEqual(nextDay, heldPath);
    assert.equal(ctx.files.has(nextDay), false, "不得写进第二天的日记");
  });
  assert.ok((ctx.files.get(heldPath) ?? "").includes("跨天速记"), "必须写进挂起时的那篇日记");
  assert.ok(ctx.store.data.memos.some((memo) => memo.text === "跨天速记"), "速记记录仍要入库");

  const log = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const logHeld = (await log.api.recordWorkLog({ task: "跨天日志", summary: "s" })) as HoldResult;
  const logPath = log.pendingWrites[0].path;
  await withShiftedClock(1, async () => {
    await log.api.approvePendingWrite(pendingIdOf(logHeld));
  });
  assert.ok((log.files.get(logPath) ?? "").includes("跨天日志"), "工作日志按挂起时的日期落盘");

  const know = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const knowHeld = (await know.api.addKnowledge({ title: "跨天知识", content: "正文" })) as HoldResult;
  const knowPath = know.pendingWrites[0].path;
  await withShiftedClock(1, async () => {
    await know.api.approvePendingWrite(pendingIdOf(knowHeld));
  });
  assert.ok((know.files.get(knowPath) ?? "").includes("跨天知识"), "知识笔记按挂起时的日期落盘");
});

test("vault.process：patch 与 frontmatter 以回调给出的当前内容为基线", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { "notes/a.md": "原文\n" });
  const vault = ctx.plugin.app.vault as unknown as {
    read: (f: { path: string }) => Promise<string>;
    process: (f: { path: string }, cb: (data: string) => string) => Promise<void>;
  };
  vault.read = async () => "原文\n";
  vault.process = async (f, cb) => {
    ctx.files.set(f.path, cb("并发编辑后的原文\n"));
  };
  const backups: string[] = [];
  ctx.api.backupNote = (_p: string, content: string) => {
    backups.push(content);
    return "snap-1";
  };

  await ctx.api.patchNote({ path: "notes/a.md", find: "原文", content: "新" });
  assert.equal(ctx.files.get("notes/a.md"), "并发编辑后的新\n", "补丁必须应用到回调内容上");
  assert.equal(backups[0], "并发编辑后的原文\n", "快照必须取回调内容，不能用先前读到的副本");

  const front = fakeConfirmPlugin({ agentWorkMode: "auto" }, { "notes/b.md": "正文\n" });
  const frontVault = front.plugin.app.vault as unknown as typeof vault;
  frontVault.read = async () => "正文\n";
  frontVault.process = async (f, cb) => {
    front.files.set(f.path, cb("并发编辑后的正文\n"));
  };
  const frontBackups: string[] = [];
  front.api.backupNote = (_p: string, content: string) => {
    frontBackups.push(content);
    return "snap-2";
  };
  await front.api.updateFrontmatter("notes/b.md", { status: "done" });
  assert.match(front.files.get("notes/b.md") ?? "", /并发编辑后的正文/, "frontmatter 必须基于回调内容");
  assert.equal(frontBackups[0], "并发编辑后的正文\n");
});

test("vault.process：回退的「回退前快照」取回调内容，不取先前读到的副本", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-restore-"));
  try {
    const dir = path.join(tmp, ".obsidian", "plugins", "sediment", "backups");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "snap-1"), "快照内容\n", "utf8");
    const files = new Map<string, string>([["notes/a.md", "磁盘旧内容\n"]]);
    const decisions: Array<Record<string, unknown>> = [];
    const backups: string[] = [];
    const vault = {
      configDir: ".obsidian",
      adapter: { getFullPath: (p: string) => path.join(tmp, p) },
      read: async () => "先前读到的旧副本\n",
      process: async (f: { path: string }, cb: (data: string) => string) => {
        files.set(f.path, cb("并发编辑后的当前内容\n"));
      },
    };
    const plugin = {
      app: { vault },
      store: {
        data: { snapshots: [{ id: "snap-1", path: "notes/a.md" }] },
        recordWriteDecision: (record: Record<string, unknown>) => decisions.push(record),
      },
      agentApi: {
        backupNote: (_p: string, content: string) => {
          backups.push(content);
          return "rollback-1";
        },
      },
    };
    await restoreBackup(plugin as never, new TFileWithPath("notes/a.md"), "snap-1");
    assert.equal(files.get("notes/a.md"), "快照内容\n");
    assert.equal(backups[0], "并发编辑后的当前内容\n", "回退前快照必须取回调内容");
    assert.equal(decisions[0].beforeHash, contentHash("并发编辑后的当前内容\n"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 第三批：main.ts 与语义索引
// （导出战报不过读门禁 / 最长连续同口径 / 增量串行 / 启动兜底 / 画风直选 / 嵌入代码入口）
// ---------------------------------------------------------------------------

interface CapturedCommand {
  id: string;
  name: string;
  callback?: () => unknown;
}

/** registerCommands 注册期只用到 this.addCommand：用一个假宿主把命令表抓出来。 */
function capturePluginCommands(host: Record<string, unknown>): Map<string, CapturedCommand> {
  const commands = new Map<string, CapturedCommand>();
  const proto = SedimentPlugin.prototype as unknown as { registerCommands(this: unknown): void };
  const store = host.store as { settings: SedimentSettings };
  store.settings.profile = "custom";
  store.settings.customModules = "stats,decor";
  proto.registerCommands.call({
    ...host,
    moduleCommands: new Set(),
    addCommand: (command: CapturedCommand) => {
      commands.set(command.id, command);
      return command;
    },
  });
  return commands;
}

function commandOf(commands: Map<string, CapturedCommand>, id: string): () => unknown {
  const command = commands.get(id);
  assert.ok(command?.callback, `命令 ${id} 必须已注册`);
  return command!.callback!;
}

interface FakeMenuItem {
  title: string;
  checked: boolean | null;
  click: (() => void) | null;
  setTitle(title: string): FakeMenuItem;
  setChecked(checked: boolean | null): FakeMenuItem;
  onClick(handler: () => void): FakeMenuItem;
}

/** 菜单桩：记录标题/勾选/点击回调，供命令面板用例断言「直选」而非循环切换。 */
class FakeMenu {
  items: FakeMenuItem[] = [];
  shownAt: { x: number; y: number } | null = null;

  addItem(cb: (item: FakeMenuItem) => void): this {
    const item: FakeMenuItem = {
      title: "",
      checked: null,
      click: null,
      setTitle(title) {
        item.title = title;
        return item;
      },
      setChecked(checked) {
        item.checked = checked;
        return item;
      },
      onClick(handler) {
        item.click = handler;
        return item;
      },
    };
    cb(item);
    this.items.push(item);
    return this;
  }

  showAtPosition(position: { x: number; y: number }): this {
    this.shownAt = position;
    return this;
  }

  showAtMouseEvent(): this {
    return this;
  }
}

/**
 * 桩模块已导出 Menu（onload 用例靠它启动）；这里临时换成记录型假 Menu 以断言菜单项。
 * 走 require.cache 而不是 require("obsidian")——运行器加载完束就还原了模块拦截，
 * 之后再 require("obsidian") 会去解析真实包（main 为空）而失败。
 */
async function withFakeMenu(run: (menus: FakeMenu[]) => Promise<void> | void): Promise<void> {
  const stubPath = path.resolve(process.cwd(), "tests", "obsidian-stub.cjs");
  const stub = require.cache[stubPath]?.exports as Record<string, unknown> | undefined;
  assert.ok(stub, "测试桩模块应已在束加载时被缓存");
  const previous = stub!.Menu;
  const menus: FakeMenu[] = [];
  stub!.Menu = class extends FakeMenu {
    constructor() {
      super();
      menus.push(this);
    }
  };
  try {
    await run(menus);
  } finally {
    if (previous === undefined) delete stub!.Menu;
    else stub!.Menu = previous;
  }
}

/** 命令面板弹菜单要读 window 尺寸；detectLocale 也会读 window.moment，用完必须还原。 */
async function withFakeWindow(run: () => Promise<void> | void): Promise<void> {
  const holder = globalThis as unknown as Record<string, unknown>;
  const previous = holder.window;
  holder.window = { innerWidth: 1200, innerHeight: 900 };
  try {
    await run();
  } finally {
    if (previous === undefined) delete holder.window;
    else holder.window = previous;
  }
}

/** exportTodayReport 走全局 createEl 画布：给 Node 补一个只记录绘制文本的假画布。 */
function withFakeCanvas(run: (drawn: string[]) => void): void {
  const holder = globalThis as unknown as Record<string, unknown>;
  const previous = holder.createEl;
  const drawn: string[] = [];
  const context = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    font: "",
    fillRect() {},
    strokeRect() {},
    fillText(text: string) {
      drawn.push(String(text));
    },
    measureText(text: string) {
      return { width: String(text).length * 8 };
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    toDataURL: () => "data:image/png;base64,stub",
  };
  holder.createEl = (tag: string) =>
    tag === "canvas" ? canvas : { download: "", href: "", click() {} };
  try {
    run(drawn);
  } finally {
    if (previous === undefined) delete holder.createEl;
    else holder.createEl = previous;
  }
}

/** 剪贴板桩：记录写入的文本。 */
async function withFakeClipboard(run: (written: string[]) => Promise<void> | void): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const written: string[] = [];
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard: { writeText: async (text: string) => { written.push(String(text)); } } },
    configurable: true,
    writable: true,
  });
  try {
    await run(written);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    else delete (globalThis as unknown as Record<string, unknown>).navigator;
  }
}

async function withLocale(locale: "zh" | "en", run: () => Promise<void> | void): Promise<void> {
  const previous = getLocale();
  setLocale(locale);
  try {
    await run();
  } finally {
    setLocale(previous);
  }
}

const flush = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 0));

test("导出今日战报：关闭「允许读取」仍能导出（数据直读 store，不再过 Agent 读门禁）", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", agentAllowRead: false }, {});
  assert.throws(
    () => ctx.api.getToday(),
    (error: unknown) => {
      const e = asApiError(error);
      assert.equal(e.code, "OPERATION_DENIED");
      assert.equal(e.status, 403);
      return true;
    },
    "前置条件：关闭允许读取后 getToday 必须 403"
  );

  const commands = capturePluginCommands({ store: ctx.store, agentApi: ctx.api });
  const run = commandOf(commands, "export-today-report");
  await withLocale("zh", () => {
    withFakeCanvas((drawn) => {
      run();
      assert.ok(drawn.includes(dateKey(new Date())), "战报必须画出今天的日期");
    });
  });
});

test("战报「最长连续」与看板同口径：contribution>0 但无活跃指标的日子不算连续", async () => {
  const ctx = fakeConfirmPlugin({}, {});
  const today = parseKey(dateKey(new Date()));
  const keys = [-3, -2, -1].map((offset) => dateKey(addDays(today, offset)));
  ctx.store.data.days = {
    [keys[0]]: day({ wordsAdded: 120, contribution: 30 }),
    [keys[1]]: day({ wordsAdded: 80, contribution: 20 }),
    // 只有贡献分、没有任何活跃指标：isActiveDay 为假，旧口径（contribution>0）会把它算进连续。
    [keys[2]]: day({ contribution: 42 }),
  };
  assert.equal(isActiveDay(ctx.store.getDay(keys[2])), false, "前置条件：第三天 isActiveDay 必须为假");
  assert.ok(ctx.store.getDay(keys[2]).contribution > 0, "前置条件：第三天 contribution 必须 > 0");
  const contributionBased = Object.keys(ctx.store.data.days).filter(
    (key) => ctx.store.getDay(key).contribution > 0
  ).length;
  assert.equal(contributionBased, 3, "旧口径会把第三天算进去（这正是要修的分歧）");

  const panelLongest = DashboardView.prototype.longestStreak.call({
    plugin: { store: ctx.store },
  } as never);
  assert.equal(panelLongest, 2, "看板口径：只有两天活跃");

  const commands = capturePluginCommands({ store: ctx.store });
  const run = commandOf(commands, "export-today-report");
  const drawn: string[] = [];
  await withLocale("zh", () => {
    withFakeCanvas((lines) => {
      run();
      drawn.push(...lines);
    });
  });
  const streakLine = drawn.find((text) => text.includes("最长"));
  assert.ok(streakLine, "战报必须画出连续/最长一行");
  assert.equal(
    streakLine,
    tf("连续 {streak} 天 / 最长 {longest} 天", { streak: 0, longest: 2 }),
    "战报最长连续必须与看板 isActiveDay 口径一致"
  );
});

test("语义索引：并发两次 invalidatePath 同一路径，DF/documents 不重复累加", async () => {
  const ctx = fakeSemanticPlugin({ "a.md": "apple pie" }, {});
  const index = new SemanticIndex(ctx.plugin, fakeEmbed);
  // 先建索引：dirty 状态下 invalidatePath 只走全量失效，测不到增量路径。
  await index.search("apple");
  const vault = (ctx.plugin as unknown as {
    app: { vault: { cachedRead: (file: { path: string }) => Promise<string> } };
  }).app.vault;
  const original = vault.cachedRead;
  // 放慢读盘：让两次更新的「读文件」阶段重叠；未串行时第二次会重复累加 DF/documents。
  vault.cachedRead = async (file) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return original(file);
  };
  try {
    await Promise.all([index.invalidatePath("a.md"), index.invalidatePath("a.md")]);
  } finally {
    vault.cachedRead = original;
  }
  const state = index as unknown as {
    documents: number;
    documentFrequency: Map<string, number>;
  };
  assert.equal(state.documents, 1, "同一路径两次更新不得把文档数加两次");
  assert.equal(state.documentFrequency.get("apple"), 1, "DF 不得重复累加");
});

test("启动：loadData 抛错时预读语言不阻断启动，语言回退默认", async () => {
  const proto = SedimentPlugin.prototype as unknown as {
    preloadLocale(this: unknown): Promise<void>;
  };
  const holder = globalThis as unknown as Record<string, unknown>;
  const previousWindow = holder.window;
  // detectLocale 会读 window.moment：这里必须保证没有残留的假 window，否则回退语言不确定。
  delete holder.window;
  const previousLocale = getLocale();
  const originalError = console.error;
  let logged = 0;
  console.error = () => {
    logged += 1;
  };
  try {
    setLocale("en");
    let calls = 0;
    await proto.preloadLocale.call({
      loadData: async () => {
        calls += 1;
        throw new Error("data.json 损坏");
      },
    });
    assert.equal(calls, 1, "预读语言必须真的去读一次");
    assert.equal(getLocale(), "zh", "读失败必须回退默认语言，而不是让 onload 抛出");
    assert.equal(logged, 1, "失败必须留日志，不能静默吞掉");
  } finally {
    console.error = originalError;
    setLocale(previousLocale);
    if (previousWindow === undefined) delete holder.window;
    else holder.window = previousWindow;
  }
});

test("画风命令：弹直选菜单而不是循环切换", async () => {
  const ctx = fakeConfirmPlugin({ multiArtStyle: true, artStyle: "lake" }, {});
  let saved = 0;
  let refreshed = 0;
  const commands = capturePluginCommands({
    store: ctx.store,
    saveSettings: async () => {
      saved += 1;
    },
    refreshViews: () => {
      refreshed += 1;
    },
  });
  const run = commandOf(commands, "cycle-art-style");
  await withLocale("zh", async () => {
    await withFakeWindow(() =>
      withFakeMenu((menus) => {
        run();
        assert.equal(menus.length, 1, "必须弹出直选菜单");
        assert.equal(
          ctx.store.settings.artStyle,
          "lake",
          "未点选前不得像循环切换那样自动改画风"
        );
        assert.deepEqual(
          menus[0].items.map((item) => item.title),
          [t("像素湖面"), t("水墨山水"), t("像素城市")]
        );
        assert.deepEqual(menus[0].items.map((item) => item.checked), [true, false, false]);
        assert.ok(menus[0].shownAt, "菜单必须定位显示");
        menus[0].items[2].click?.();
        assert.equal(ctx.store.settings.artStyle, "city", "点选后直接切到目标画风");
        assert.equal(saved, 1, "点选后必须保存设置");
        assert.equal(refreshed, 1, "点选后必须刷新看板");
      })
    );
  });
});

test("复制嵌入代码：命令把围栏片段写进剪贴板并提示", async () => {
  const ctx = fakeConfirmPlugin({}, {});
  const commands = capturePluginCommands({ store: ctx.store });
  const run = commandOf(commands, "copy-embed-code");
  await withLocale("zh", async () => {
    await withFakeWindow(async () => {
      await withFakeMenu(async (menus) => {
        await withFakeClipboard(async (written) => {
          run();
          assert.equal(menus.length, 1, "必须弹出两个代码块的选择菜单");
          assert.deepEqual(
            menus[0].items.map((item) => item.title),
            [t("热力图嵌入代码"), t("今日快照嵌入代码")]
          );
          noticeMessages.length = 0;
          menus[0].items[0].click?.();
          await flush();
          assert.deepEqual(written, ["```sediment-heatmap\nmetric: contribution\nweeks: 53\n```"]);
          assert.ok(
            noticeMessages.some((message) => message.includes("sediment-heatmap")),
            "成功后必须提示复制的是哪个代码块"
          );
          menus[0].items[1].click?.();
          await flush();
          assert.equal(written[1], "```sediment-today\n```");
        });
      });
    });
  });
});


test("getToday().streak 与看板同一口径：夏令时回拨日不把同一天重复计入", () => {
  const ctx = fakeConfirmPlugin({}, {});
  // 11-01 是北美回拨日（当天 25 小时）：按「减 24 小时」往回走会停在同一天重复计数。
  for (const key of ["2026-11-01", "2026-10-31", "2026-10-30"]) {
    ctx.store.updateDay(key, (day) => {
      day.wordsAdded = 100;
    });
  }
  const RealDate = Date;
  const fixedAt = new RealDate("2026-11-01T23:30:00-05:00").getTime();
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(fixedAt);
      else super(...(args as [number]));
    }
    static override now(): number {
      return fixedAt;
    }
  }
  const previousTz = process.env.TZ;
  const previousDate = globalThis.Date;
  try {
    process.env.TZ = "America/New_York";
    globalThis.Date = FixedDate as unknown as DateConstructor;
    assert.equal(ctx.api.getToday().date, "2026-11-01", "前置条件：当天必须落在回拨日");
    assert.equal(
      ctx.api.getToday().streak,
      3,
      "三个活跃日必须算 3 天；按「减 24 小时」会把 11-01 重复计入变成 4"
    );
  } finally {
    globalThis.Date = previousDate;
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("approval preserves append payload across rebases and legacy records", async () => {
  const path = "notes/a.md";
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { [path]: "base" });
  const append = async (text: string) => pendingIdOf(await ctx.api.writeNote(path, text, "append") as HoldResult);
  const first = await append("one");
  const second = await append("two");
  await ctx.api.approvePendingWrite(first);
  assert.equal(ctx.files.get(path), "base\n\none");
  assert.equal(ctx.pendingWrites[0].after, "base\n\none\n\ntwo");
  await ctx.api.approvePendingWrite(second);
  const legacy = await append("three");
  delete ctx.pendingWrites[0].request.args.content;
  await ctx.api.approvePendingWrite(legacy);
  assert.equal(ctx.files.get(path), "base\n\none\n\ntwo\n\nthree");
});

test("approval rechecks content inside process", async () => {
  const path = "notes/a.md";
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { [path]: "base" });
  ctx.store.settings.agentAllowOverwrite = true;
  const id = pendingIdOf(await ctx.api.writeNote(path, "new", "overwrite") as HoldResult);
  const vault = ctx.plugin.app.vault;
  const processFile = vault.process.bind(vault);
  vault.process = (...args: unknown[]) => {
    ctx.files.set(path, "human");
    return processFile(...args);
  };
  await assert.rejects(ctx.api.approvePendingWrite(id), e => asApiError(e).code === "CONTENT_CHANGED");
  assert.equal(ctx.files.get(path), "human");
  assert.equal(ctx.pendingWrites.length, 1);
});

test("failed memo stays pending and retries on the approved path", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
  const id = pendingIdOf(await ctx.api.addMemo("memo") as HoldResult);
  const path = ctx.pendingWrites[0].path;
  ctx.store.settings.dailyNoteFolder = "different";
  const add = ctx.plugin.memos.add;
  ctx.plugin.memos.add = async () => null;
  await assert.rejects(ctx.api.approvePendingWrite(id), e => asApiError(e).code === "WRITE_FAILED");
  assert.equal(ctx.store.data.writeDecisions.length, 0);
  assert.equal(ctx.pendingWrites.length, 1);
  ctx.plugin.memos.add = add;
  await ctx.api.approvePendingWrite(id);
  assert.ok(ctx.files.get(path)?.includes("memo"));
});

test("review rules preserve protected folders, sets and explicit holds", () => {
  const s = { ...DEFAULT_SETTINGS, agentAutoCreateFolder: "Inbox", agentReviewFolders: "Inbox/private,Finance" };
  assert.equal(needsReview(s, "Inbox/x.md", {}, "create"), false);
  assert.equal(needsReview(s, "Inbox2/x.md", {}, "create"), true);
  assert.equal(needsReview(s, "Inbox/Private/x.md", {}, "create"), true);
  assert.equal(needsReview(s, "Inbox/x.md", { hold: true }, "create"), true);
  assert.equal(needsReview(s, "Inbox/x.md", { changeSetId: "set" }, "create"), true);
  s.agentWorkMode = "auto";
  s.agentReviewOverwrites = true;
  assert.equal(needsReview(s, "Finance/a.md"), true);
  assert.equal(needsReview(s, "Other/a.md", {}, "overwrite"), true);
  assert.equal(needsReview(s, "Other/a.md"), false);
});

test("multi-file approval records reasons and detects later edits", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const ids: string[] = [];
  for (const path of ["a.md", "b.md"]) {
    const held = await ctx.api.writeNote(path, "new", "create", false, {
      agent: "alice", changeSetId: "job-1", rationale: "source note",
    });
    ids.push(pendingIdOf(held as HoldResult));
    assert.equal(reviewRisk(ctx.pendingWrites[0]), "low");
  }
  assert.deepEqual((await ctx.api.approvePendingBatch(ids)).approved, ids);
  assert.equal(ctx.store.data.writeDecisions[0].changeSetId, "job-1");
  assert.equal(ctx.store.data.writeDecisions[0].rationale, "source note");
  assert.deepEqual(await scanChanges(ctx.plugin as never), []);
  ctx.files.set("a.md", "manual");
  assert.equal((await scanChanges(ctx.plugin as never)).length, 1);
});

test("restore plan rejects missing snapshots and discontinuous changes", () => {
  const base = { id: "1", pendingId: "id", time: "", decision: "approved" as const, path: "a.md",
    tool: "write_note", agent: "alice", changeSetId: "job-1", beforeHash: "a", afterHash: "b", snapshotId: "s1" };
  const next = { ...base, id: "2", beforeHash: "b", afterHash: "c", snapshotId: "s2" };
  assert.deepEqual(recoveryTarget([next, base]), { path: "a.md", id: "s1", expectedHash: "c", snapshotHash: "a" });
  assert.equal(recoveryTarget([{ ...next, beforeHash: "manual" }, base]), null);
  assert.equal(recoveryTarget([next, { ...base, snapshotId: undefined }]), null);
  assert.equal(recoveryTarget([next, { ...base, agent: "bob" }]), null);
});

test("batch restore skips later human edits and takes a rollback snapshot", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sediment-set-"));
  try {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", enableAuditSnapshot: true }, { "a.md": "A", "b.md": "B" });
    ctx.plugin.agentApi = ctx.api;
    ctx.plugin.app.vault.adapter = { getFullPath: (p: string) => path.join(tmp, p) };
    ctx.plugin.app.vault.configDir = ".obsidian";
    for (const target of ["a.md", "b.md"]) {
      const held = await ctx.api.writeNote(target, "edit", "append", false, { changeSetId: "test", agent: "alice" });
      await ctx.api.approvePendingWrite(pendingIdOf(held as HoldResult));
    }
    const rows = [...ctx.store.data.writeDecisions];
    ctx.files.set("b.md", "manual");
    const report = await restoreSet(ctx.plugin as never, rows);
    assert.equal(ctx.files.get("a.md"), "A", report.join(", "));
    assert.equal(ctx.files.get("b.md"), "manual");
    assert.equal(ctx.store.data.writeDecisions[0].reason, "restore_snapshot");
    assert.equal(ctx.store.data.snapshots.length, 3);
    // Restore the pre-rollback snapshot through the same approval path as MCP.
    ctx.store.settings.agentAllowOverwrite = true;
    const undo = await ctx.api.revertAgentChange(ctx.store.data.snapshots[0].id);
    const pendingId = pendingIdOf(undo as HoldResult);
    await ctx.api.approvePendingWrite(pendingId);
    assert.equal(ctx.files.get("a.md"), "A\n\nedit");
    assert.equal(ctx.api.pendingStatus(pendingId)[0].status, "approved");
    assert.equal(ctx.store.data.writeDecisions.filter(d => d.pendingId === pendingId).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test("2.0.1 snapshot failure cancels an existing-note write", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", enableAuditSnapshot: true }, { "a.md": "original" });
  await assert.rejects(ctx.api.writeNote("a.md", "next", "append"), error => asApiError(error).code === "SNAPSHOT_FAILED");
  assert.equal(ctx.files.get("a.md"), "original");
});

test("2.0.1 in-flight idempotency claims cannot be evicted or expire", async () => {
  let now = 0;
  const store = new IdempotencyStore({ttlMs: 10, maxEntries: 1, now: () => now});
  assert.equal(store.claim("a"), null);
  const waiter = store.claim("a");
  now = 100;
  assert.equal(store.claim("a"), waiter);
  assert.equal(store.claim("b"), null);
  store.settle("a", {status: 200, body: "ok"});
  assert.deepEqual(await Promise.race([waiter, new Promise(resolve => setTimeout(() => resolve("timeout"), 100))]), {status: 200, body: "ok"});
  store.settle("b", {status: 200, body: "ok"});
});

test("2.0.1 repeated idempotency key with different payload is rejected", async () => {
  await withAgentServer({}, {"a.md": "base"}, 60000, async ({post,ctx}) => {
    assert.match(await post({path: "a.md", content: "first", mode: "append"}, "same"), /^HTTP\/1\.1 200/);
    assert.match(await post({path: "a.md", content: "other", mode: "append"}, "same"), /IDEMPOTENCY_CONFLICT/);
    assert.equal(ctx.files.get("a.md"), "base\n\nfirst");
    assert.ok(ctx.store.data.requestReceipts?.some(r => r.state === "completed"));
  });
});

test("2.0.1 interrupted approval recovery verifies content and never replays", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode: "confirm", agentAllowOverwrite: true}, {"a.md": "base", "b.md": "base"});
  const first = pendingIdOf(await ctx.api.writeNote("a.md", "expected", "overwrite"));
  const second = pendingIdOf(await ctx.api.writeNote("b.md", "expected", "overwrite"));
  for (const record of ctx.pendingWrites) record.transactionState = "applying";
  ctx.files.set("a.md", "expected");
  ctx.files.set("b.md", "unexpected");
  await ctx.store.recoverInterruptedWrites();
  assert.equal(ctx.api.pendingStatus(first)[0].transactionState, "applied");
  assert.equal(ctx.api.pendingStatus(second)[0].transactionState, "failed");
  assert.equal(ctx.files.get("b.md"), "unexpected");
  assert.equal(await ctx.store.revalidatePendingStale(second), false);
  await assert.rejects(ctx.api.approvePendingWrite(second));
});

test("2.0.1 read gates also filter stored memo and log search matches", async () => {
  const ctx = fakeConfirmPlugin({deniedFolders: "Private"});
  ctx.store.data.memos.push({id:"m", date:dateKey(new Date()), time:"00:00", text:"needle", tags:[], converted:false, sourcePath:"Private/note.md"});
  ctx.store.data.workLogs.push({id:"w", date:dateKey(new Date()), time:"00:00", agent:"test", task:"needle", summary:"needle", decisions:"", files:["Private/note.md"], learnings:"", openQuestions:"", tags:[]});
  assert.deepEqual(await ctx.api.searchNotes("needle"), []);
});

test("2.0.1 interrupted request receipts persist as failed instead of replaying", async () => {
  const ctx = fakeConfirmPlugin();
  await ctx.store.beginRequestReceipt({scope:"scope", fingerprint:"fp", state:"applying", expiresAt:100}, 0);
  await ctx.store.recoverInterruptedWrites();
  assert.equal(ctx.store.getRequestReceipt("scope", 1000)?.state, "failed");
});
