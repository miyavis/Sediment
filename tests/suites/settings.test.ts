// settings — 设置页纯函数：工作模式权限矩阵与输入解析
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  permissionsForWorkMode,
  parseDailyNoteFormat,
  parseBackupKeep,
  parsePort,
  validateFolderInput,
} from "../../src/ui/settings-pure";
import { WORK_MODES, WORK_MODE_LABELS } from "../../src/agent/work-mode";
import {
  WORK_MODE_SWITCH_TOGGLES,
  workModeDescription,
  workModeSwitchConfirmText,
} from "../../src/ui/settings-agent";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, SIMPLE_SECTION_IDS, settingsSection } from "../../src/ui/settings-sections";

test("设置导航完整覆盖每个分区且无重复", () => {
  const ids = SETTINGS_GROUPS.flatMap(([, keys]) => keys);
  assert.deepEqual(ids.sort(), SETTINGS_SECTIONS.map(s => s.id).sort());
  assert.deepEqual(SETTINGS_GROUPS.find(([name]) => name === "Agent")?.[1], ["agent", "connection", "clients"]);
});
import { Modal, type App, type Setting } from "obsidian";
import { DEFAULT_SETTINGS, type SedimentSettings } from "../../src/types";
import { getLocale, setLocale } from "../../src/i18n";
import { STATS_SCOPE_HINT, WORDS_PER_WRITE_CAP_DESC } from "../../src/ui/settings-stats";
import { renderDataCorruptionCard } from "../../src/ui/settings-backup";
import { SedimentSettingTab, renderDiagnosticsSettings, renderOnboardingCards } from "../../src/ui/settings-tab";
import type { SettingsSectionContext } from "../../src/ui/settings-context";
import {
  shouldShowOnboarding,
  shouldShowSettingsOnboarding,
} from "../../src/views/dashboard/onboarding";

test("SIMPLE_SECTION_IDS：简洁模式只保留审计链路分区，排除外观/实验、统计口径与检索增强", () => {
  assert.deepEqual(
    SETTINGS_SECTIONS.filter((section) => SIMPLE_SECTION_IDS.has(section.id)).map((section) => section.id),
    ["basics", "agent", "backup", "connection", "clients"],
    "首屏按声明顺序保留基础、备份与 Agent 接入"
  );
  assert.ok(!SIMPLE_SECTION_IDS.has("appearance"), "外观与实验留在「全部」");
  assert.ok(!SIMPLE_SECTION_IDS.has("stats"), "统计权重留在「全部」");
  assert.ok(!SIMPLE_SECTION_IDS.has("search"), "检索增强留在「全部」");
});

test("设置 IA：外观/实验独立成区，审计相关目录与黑名单项留在简洁可见的分区", () => {
  const appearanceKeys = [
    "artStyle",
    "multiArtStyle",
    "showPoster",
    "showMoonPhase",
    "showMemoWander",
    "focusTrackingEnabled",
    "dailyWordGoal",
    "layoutDensity",
    "reducedMotion",
  ];
  const appearance = settingsSection("appearance");
  for (const key of appearanceKeys) {
    assert.ok(appearance.keys.includes(key), `${key} 应归入外观与实验区`);
    assert.ok(!SETTINGS_SECTIONS[0].keys.includes(key), `${key} 不应留在基础区（简洁模式会整区展示基础）`);
  }
  const agent = settingsSection("agent");
  for (const key of ["workLogFolder", "knowledgeFolder", "knowledgeCategories", "deniedFolders", "deniedTags"]) {
    assert.ok(agent.keys.includes(key), `${key} 应留在简洁可见的 Agent 区`);
  }
  assert.ok(settingsSection("backup").keys.includes("archiveFolder"), "归档目录留在简洁可见的备份区");
});

test("permissionsForWorkMode：只读档只开读取", () => {
  assert.deepEqual(permissionsForWorkMode("readonly"), {
    read: true,
    create: false,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("permissionsForWorkMode：草稿档开读取与新建，不开修改/覆盖", () => {
  assert.deepEqual(permissionsForWorkMode("draft"), {
    read: true,
    create: true,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("permissionsForWorkMode：确认与自动档开放写入，但删除始终关闭", () => {
  for (const mode of ["confirm", "auto"] as const) {
    assert.deepEqual(permissionsForWorkMode(mode), {
      read: true,
      create: true,
      patch: true,
      overwrite: true,
      delete: false,
    });
  }
});

test("permissionsForWorkMode：所有档位都不得开放删除", () => {
  for (const mode of WORK_MODES) {
    assert.equal(permissionsForWorkMode(mode).delete, false, `${mode} 不应允许删除`);
  }
});

test("permissionsForWorkMode：未知档位回退最小权限，不开放写入", () => {
  const unknown = permissionsForWorkMode("bogus" as never);
  assert.deepEqual(unknown, {
    read: true,
    create: false,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("工作模式标签：draft 档改名「仅新建」，权限档案不变（仍只读+新建）", () => {
  assert.equal(WORK_MODE_LABELS.draft, "仅新建", "标签必须改为「仅新建」，不再叫「草稿」");
  assert.deepEqual(permissionsForWorkMode("draft"), {
    read: true,
    create: true,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("切换确认文案：只重置 3 个读写开关，全量覆盖保持显式设置", () => {
  assert.equal(WORK_MODE_SWITCH_TOGGLES.length, 3, "切换工作模式只覆写读取/新建/局部修改");
  assert.ok(
    !WORK_MODE_SWITCH_TOGGLES.some((toggle) => (toggle.key as string) === "agentAllowOverwrite"),
    "全量覆盖必须由用户显式开启，切换档位不得改写它"
  );
  const text = workModeSwitchConfirmText("confirm");
  for (const name of ["允许读取", "允许新建", "允许局部修改"]) {
    assert.ok(text.includes(name), `文案应列出开关 ${name}`);
  }
  assert.ok(
    text.includes("「允许全量覆盖」需单独设置，不受切换影响"),
    "确认文案要说明全量覆盖不被切换改写"
  );
  assert.ok(!/重置[^。]*允许删除/.test(text), "不得声称会重置「允许删除」开关");
  assert.ok(text.includes("删除始终关闭"), "保留「删除始终关闭」的说明");
});

test("切换确认文案：切到「仅新建」档必须写清可读可新建、不改已有笔记、直接落盘", () => {
  const text = workModeSwitchConfirmText("draft");
  assert.ok(text.includes("仅新建"), "确认文案应带新标签");
  assert.ok(
    text.includes("可读可新建，不修改已有笔记，写入直接落盘"),
    "确认文案应说明该档真实行为"
  );
  assert.ok(workModeDescription("draft").includes("可读可新建，不修改已有笔记，写入直接落盘"));
});

test("parseDailyNoteFormat：接受 YYYY / MM / DD 组合，空值回退默认", () => {
  assert.deepEqual(parseDailyNoteFormat("YYYY-MM-DD"), { format: "YYYY-MM-DD", unsupported: [] });
  assert.deepEqual(parseDailyNoteFormat("YYYY/MM/DD"), { format: "YYYY/MM/DD", unsupported: [] });
  assert.deepEqual(parseDailyNoteFormat(""), { format: "YYYY-MM-DD", unsupported: [] });
});

test("parseDailyNoteFormat：返回不受支持的占位符供调用方提示", () => {
  assert.deepEqual(parseDailyNoteFormat("YYYY-MM-DD-HH"), {
    format: "YYYY-MM-DD-HH",
    unsupported: ["HH"],
  });
  assert.deepEqual(parseDailyNoteFormat("yyyy-mm-dd"), {
    format: "yyyy-mm-dd",
    unsupported: ["yyyy", "mm", "dd"],
  });
});

test("parseBackupKeep：仅正整数有效，否则回退 10", () => {
  assert.deepEqual(parseBackupKeep("10"), { count: 10, valid: true });
  assert.deepEqual(parseBackupKeep("1"), { count: 1, valid: true });
  for (const value of ["0", "-3", "2.5", "abc", ""]) {
    assert.deepEqual(parseBackupKeep(value), { count: 10, valid: false }, `输入 ${value}`);
  }
});

test("parsePort：只接受 1–65535 的整数", () => {
  assert.equal(parsePort("27123"), 27123);
  assert.equal(parsePort("1"), 1);
  assert.equal(parsePort("65535"), 65535);
  for (const value of ["0", "65536", "-1", "1.5", "abc", ""]) {
    assert.equal(parsePort(value), null, `输入 ${value}`);
  }
});

test("validateFolderInput：列表拆分归一化，拒绝越界与非法写法", () => {
  assert.deepEqual(validateFolderInput("knowledge, projects，agent-logs ", true), {
    ok: true,
    value: "knowledge, projects, agent-logs",
  });
  assert.deepEqual(validateFolderInput("", true), { ok: true, value: "" });
  assert.deepEqual(validateFolderInput("Sediment/knowledge/", false), {
    ok: true,
    value: "Sediment/knowledge",
  });
  for (const value of ["../secret", "a/../b", "/etc", "C:/x", "a\\b", "a//b", ".", "财务.", "a/项目."]) {
    const result = validateFolderInput(value, false);
    assert.equal(result.ok, false, `应拒绝 ${value}`);
    assert.ok(result.invalid, "应给出首个不合法片段");
  }
  assert.equal(validateFolderInput("知识/项目", false).ok, true, "CJK 与子路径合法");
});

// ---------------------------------------------------------------------------
// 第三批：设置页文案与入口（重置文案 / 统计口径 / 诊断日志 / 引导开关 / 损坏出口）
// ---------------------------------------------------------------------------

test("切换确认文案：每个档位都按实际开关数量声明，且不再出现「5 个」", () => {
  for (const mode of WORK_MODES) {
    const text = workModeSwitchConfirmText(mode);
    assert.ok(
      text.includes(`重置 ${WORK_MODE_SWITCH_TOGGLES.length} 个权限开关`),
      `${mode} 档必须按真实开关数量声明`
    );
    assert.ok(!text.includes("5 个"), `${mode} 档不得再声称 5 个开关`);
    assert.ok(!text.includes("允许删除"), `${mode} 档不得把没有开关的「允许删除」列进重置清单`);
  }
  assert.ok(
    !WORK_MODE_SWITCH_TOGGLES.some((toggle) => (toggle.key as string) === "agentAllowDelete"),
    "赋值清单里不应出现删除开关"
  );
});

test("统计口径文案：封顶只影响之后的写入，不得再承诺「全量重算历史」", () => {
  for (const [name, text] of [
    ["单次写入词数上限", WORDS_PER_WRITE_CAP_DESC],
    ["统计口径说明", STATS_SCOPE_HINT],
  ] as const) {
    assert.ok(!text.includes("全量重算历史"), `${name} 不得承诺全量重算历史`);
    assert.ok(!text.includes("全量重算"), `${name} 不得出现「全量重算」`);
    assert.ok(!text.includes("立即"), `${name} 不得承诺「立即」生效`);
  }
  assert.ok(WORDS_PER_WRITE_CAP_DESC.includes("只对之后的写入生效"), "封顶文案要写明作用范围");
  assert.ok(STATS_SCOPE_HINT.includes("历史记录不会重算"), "说明要写明历史不重算");
});

/** 极简 DOM 假实现：只覆盖引导卡 / 损坏卡用到的 createEl/createDiv/createSpan/empty 与 onclick。 */
interface FakeNode {
  tag: string;
  text: string;
  classes: string[];
  attrs: Record<string, string>;
  children: FakeNode[];
  onclick: (() => void) | null;
  createEl(tag: string, info?: unknown, cb?: (el: FakeNode) => void): FakeNode;
  createDiv(info?: unknown, cb?: (el: FakeNode) => void): FakeNode;
  createSpan(info?: unknown, cb?: (el: FakeNode) => void): FakeNode;
  addClass(...names: string[]): void;
  empty(): void;
}

function fakeNode(tag = "div"): FakeNode {
  const node: FakeNode = {
    tag,
    text: "",
    classes: [],
    attrs: {},
    children: [],
    onclick: null,
    createEl(childTag, info, cb) {
      const child = fakeNode(childTag);
      const options = (typeof info === "string" ? { cls: info } : (info ?? {})) as {
        cls?: string | string[];
        text?: string;
        attr?: Record<string, string>;
      };
      if (options.cls) child.classes.push(...(Array.isArray(options.cls) ? options.cls : [options.cls]));
      if (options.text !== undefined) child.text = String(options.text);
      if (options.attr) Object.assign(child.attrs, options.attr);
      node.children.push(child);
      if (cb) cb(child);
      return child;
    },
    createDiv(info, cb) {
      return node.createEl("div", info, cb);
    },
    createSpan(info, cb) {
      return node.createEl("span", info, cb);
    },
    addClass(...names) {
      node.classes.push(...names);
    },
    empty() {
      node.children = [];
      node.text = "";
    },
  };
  return node;
}

function collectText(node: FakeNode): string {
  return [node.text, ...node.children.map((child) => collectText(child))].join(" ");
}

function findButtons(node: FakeNode, label: string): FakeNode[] {
  const out: FakeNode[] = [];
  for (const child of node.children) {
    if (child.tag === "button" && child.text === label) out.push(child);
    out.push(...findButtons(child, label));
  }
  return out;
}

/** 冲刷微任务：让卡片里的 async 按钮回调跑完。 */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface RecordedToggle {
  value?: boolean;
  handler?: (value: boolean) => void;
  setValue(value: boolean): RecordedToggle;
  onChange(cb: (value: boolean) => void): RecordedToggle;
}

interface RecordedButton {
  text: string;
  handler?: () => void;
  setButtonText(value: string): RecordedButton;
  onClick(cb: () => void): RecordedButton;
}

interface RecordedRow {
  name: string;
  desc: string;
  toggle: RecordedToggle | null;
  button: RecordedButton | null;
}

/**
 * 记录型 Setting 假实现：捕获名称、开关初值与回调，用于断言「入口存在且绑对设置项」。
 * 组件方法必须链式返回自身——源码按 obsidian 的 ToggleComponent/ButtonComponent 链式调用。
 */
function recordingSettings() {
  const rows: RecordedRow[] = [];
  const createSetting = (_el: HTMLElement): Setting => {
    const row: RecordedRow = { name: "", desc: "", toggle: null, button: null };
    rows.push(row);
    const api = {
      setName(value: string) {
        row.name = value;
        return api;
      },
      setDesc(value: string) {
        row.desc = value;
        return api;
      },
      addToggle(cb: (toggle: RecordedToggle) => void) {
        const toggle: RecordedToggle = {
          setValue(value: boolean) {
            toggle.value = value;
            return toggle;
          },
          onChange(handler: (value: boolean) => void) {
            toggle.handler = handler;
            return toggle;
          },
        };
        cb(toggle);
        row.toggle = toggle;
        return api;
      },
      addButton(cb: (button: RecordedButton) => void) {
        const button: RecordedButton = {
          text: "",
          setButtonText(value: string) {
            button.text = value;
            return button;
          },
          onClick(handler: () => void) {
            button.handler = handler;
            return button;
          },
        };
        cb(button);
        row.button = button;
        return api;
      },
    };
    return api as unknown as Setting;
  };
  return { rows, createSetting };
}

test("设置页诊断日志入口：记录开关绑定 diagnosticsEnabled，查看按钮始终可打开弹窗", () => {
  const previous = getLocale();
  setLocale("zh");
  const { rows, createSetting } = recordingSettings();
  const s = { ...DEFAULT_SETTINGS, diagnosticsEnabled: false } as SedimentSettings;
  let saves = 0;
  const opened: unknown[] = [];
  const proto = Modal.prototype as unknown as { open: () => void };
  const originalOpen = proto.open;
  proto.open = function open(this: unknown): void {
    opened.push(this);
  };
  try {
    renderDiagnosticsSettings({
      containerEl: fakeNode() as unknown as HTMLElement,
      settings: s,
      save: () => {
        saves += 1;
      },
      app: {} as App,
      records: [],
      createSetting,
    });

    const toggleRow = rows.find((row) => row.name === "记录诊断日志");
    assert.ok(toggleRow?.toggle, "设置页应有「记录诊断日志」开关");
    assert.equal(toggleRow.toggle.value, false, "开关初值必须来自 settings.diagnosticsEnabled");
    toggleRow.toggle.handler?.(true);
    assert.equal(s.diagnosticsEnabled, true, "开关必须写回 diagnosticsEnabled");
    assert.equal(saves, 1, "改开关必须落盘");

    const viewRow = rows.find((row) => row.name === "查看诊断日志");
    assert.ok(viewRow?.button, "设置页应有「查看诊断日志」按钮");
    assert.equal(viewRow.button.text, "查看诊断日志");
    // 关闭记录只影响「之后是否记录」，已记录的日志仍要能看。
    s.diagnosticsEnabled = false;
    viewRow.button.handler?.();
    assert.equal(opened.length, 1, "关闭记录开关后查看按钮仍应打开诊断弹窗");
  } finally {
    proto.open = originalOpen;
    setLocale(previous);
  }
});

test("设置页引导：看板引导与设置页引导是两个独立开关，可各自关闭与恢复", () => {
  const previous = getLocale();
  setLocale("zh");
  try {
    // 设置页引导开关由 types.ts 提供；这里显式声明期望形状，等字段落地后可直接去掉交叉类型。
    const s = {
      ...DEFAULT_SETTINGS,
      onboardingDismissed: false,
      settingsOnboardingDismissed: false,
    } as SedimentSettings & { settingsOnboardingDismissed: boolean };
    let saves = 0;
    let refreshes = 0;
    let rerenders = 0;
    const deps = (containerEl: FakeNode) => ({
      containerEl: containerEl as unknown as HTMLElement,
      settings: s,
      save: () => {
        saves += 1;
      },
      refreshViews: () => {
        refreshes += 1;
      },
      rerender: () => {
        rerenders += 1;
      },
    });

    const first = fakeNode();
    renderOnboardingCards(deps(first));
    const text = collectText(first);
    assert.ok(text.includes("待审机制"), "设置页引导必须补一段待审机制说明");
    assert.ok(text.includes("挂起"), "待审机制要写明先挂起");
    assert.ok(text.includes("采纳"), "待审机制要写明采纳后才落盘");
    assert.ok(text.includes("回退"), "待审机制要写明可回退");

    const closeSettings = findButtons(first, "关闭引导");
    assert.equal(closeSettings.length, 1, "设置页引导应可单独关闭");
    closeSettings[0].onclick?.();
    assert.equal(s.settingsOnboardingDismissed, true, "关闭设置页引导应写自己的开关");
    assert.equal(s.onboardingDismissed, false, "关闭设置页引导不得连带关掉看板引导");
    assert.equal(refreshes, 0, "设置页引导开关不应触发看板重绘");

    const second = fakeNode();
    renderOnboardingCards(deps(second));
    assert.equal(findButtons(second, "重新显示设置页引导").length, 1, "设置页引导应可单独恢复");
    const closeDashboard = findButtons(second, "关闭看板引导");
    assert.equal(closeDashboard.length, 1, "看板引导应可单独关闭");
    closeDashboard[0].onclick?.();
    assert.equal(s.onboardingDismissed, true, "关闭看板引导应写看板自己的开关");
    assert.equal(s.settingsOnboardingDismissed, true, "看板引导开关不得动设置页引导");
    assert.equal(refreshes, 1, "看板引导开关变化后应重绘看板");

    const third = fakeNode();
    renderOnboardingCards(deps(third));
    const restoreDashboard = findButtons(third, "重新显示看板引导");
    assert.equal(restoreDashboard.length, 1, "看板引导应可单独恢复");
    restoreDashboard[0].onclick?.();
    assert.equal(s.onboardingDismissed, false, "恢复看板引导应只改看板开关");
    assert.equal(s.settingsOnboardingDismissed, true, "恢复看板引导不得连带恢复设置页引导");
    assert.equal(saves, 3, "三次开关变化都要落盘");
    assert.equal(rerenders, 3, "每次开关变化后都要重绘设置页");
  } finally {
    setLocale(previous);
  }
});

test("引导可见性判定：两张卡各看各的开关", () => {
  assert.equal(shouldShowSettingsOnboarding(false), true, "未关闭时展示设置页引导");
  assert.equal(shouldShowSettingsOnboarding(true), false, "关闭后不再展示");
  const empty = { toolCalls: [] };
  assert.equal(shouldShowOnboarding(empty, false), true, "空库且未关闭时展示看板引导");
  assert.equal(shouldShowOnboarding(empty, true), false, "看板引导关闭后消失");
});

test("data.json 损坏时设置页给出「重置为新库」与「从备份恢复」两个出口", async () => {
  const previous = getLocale();
  setLocale("zh");
  try {
    let resets = 0;
    const restored: string[] = [];
    const store = {
      dataCorrupted: true,
      corruptionReason: "data.json 解析失败",
      resetToFreshData: async () => {
        resets += 1;
      },
      listDataBackups: () => [
        { name: "data-2026-11-20-083000-123-abcd.json", savedAt: Date.now(), size: 2048 },
      ],
      restoreDataBackup: async (name: string) => {
        restored.push(name);
        return { recoveryPath: "", recovery: "none" as const };
      },
    };
    let refreshes = 0;
    let rerenders = 0;
    const container = fakeNode();
    const ctx = {
      app: {},
      plugin: { store, refreshViews: () => (refreshes += 1) },
      containerEl: container,
      settings: DEFAULT_SETTINGS,
      save: () => {},
      rerender: () => (rerenders += 1),
      weightTimers: new Set<number>(),
    } as unknown as SettingsSectionContext;

    renderDataCorruptionCard(ctx, async () => true);
    const text = collectText(container);
    assert.ok(text.includes("data.json 解析失败"), "卡片必须写明 store.corruptionReason");
    const resetButton = findButtons(container, "重置为新库");
    assert.equal(resetButton.length, 1, "必须提供「重置为新库」出口");
    const restoreEntry = findButtons(container, "从备份恢复");
    assert.equal(restoreEntry.length, 1, "必须提供「从备份恢复」出口");

    resetButton[0].onclick?.();
    await flush();
    assert.equal(resets, 1, "确认后应调用 store.resetToFreshData()");

    restoreEntry[0].onclick?.();
    await flush();
    assert.ok(
      collectText(container).includes("data-2026-11-20-083000-123-abcd.json"),
      "点「从备份恢复」后应列出备份供选择"
    );
    const restoreButtons = findButtons(container, "恢复");
    assert.equal(restoreButtons.length, 1, "每条备份都要有可选的恢复入口");
    restoreButtons[0].onclick?.();
    await flush();
    assert.deepEqual(restored, ["data-2026-11-20-083000-123-abcd.json"], "选中后应调用 restoreDataBackup(name)");
    assert.equal(refreshes, 2, "两个出口成功后都要刷新看板");
    assert.equal(rerenders, 2, "两个出口成功后都要重绘设置页");

    // 未损坏时不得出现这张卡，避免正常用户被吓到。
    const clean = fakeNode();
    const cleanCtx = {
      ...ctx,
      containerEl: clean,
      plugin: { store: { ...store, dataCorrupted: false, corruptionReason: "" }, refreshViews: () => {} },
    } as unknown as SettingsSectionContext;
    renderDataCorruptionCard(cleanCtx, async () => true);
    assert.equal(collectText(clean), "", "dataCorrupted 为假时不渲染卡片");
  } finally {
    setLocale(previous);
  }
});

// Minimal DOM for the real settings search method, independent of browser layout.
class FilterElement {
  readonly children: FilterElement[] = [];
  readonly classes: Set<string>;
  readonly classList = { contains: (name: string) => this.classes.has(name) };
  constructor(cls: string, readonly textContent = "") {
    this.classes = new Set(cls.split(" ").filter(Boolean));
  }
  add(child: FilterElement): FilterElement { this.children.push(child); return child; }
  toggleClass(name: string, on: boolean): void {
    if (on) this.classes.add(name); else this.classes.delete(name);
  }
  removeClass(name: string): void { this.classes.delete(name); }
  querySelectorAll(selector: string): FilterElement[] {
    return this.children.flatMap(child =>
      [...(child.classes.has(selector.slice(1)) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string): FilterElement | undefined { return this.querySelectorAll(selector)[0]; }
  createDiv(options: { cls: string; text: string }): FilterElement {
    return this.add(new FilterElement(options.cls, options.text));
  }
}

test("设置搜索显式维护分组隐藏状态，清空搜索时恢复分组", () => {
  const root = new FilterElement("sd-settings-container is-simple");
  const a = root.add(new FilterElement("sd-settings-group is-simple"));
  const a1 = a.add(new FilterElement("sd-settings-section is-simple"));
  a1.add(new FilterElement("setting-item setting-item-heading", "基础"));
  const port = a1.add(new FilterElement("setting-item", "端口"));
  const a2 = a.add(new FilterElement("sd-settings-section"));
  const theme = a2.add(new FilterElement("setting-item", "主题"));
  const b = root.add(new FilterElement("sd-settings-group"));
  const b1 = b.add(new FilterElement("sd-settings-section"));
  b1.add(new FilterElement("setting-item", "备份"));
  const tab = Object.create(SedimentSettingTab.prototype) as {
    settingsQuery: string; applySettingsFilter(el: HTMLElement): void;
  };
  const search = (query: string) => {
    tab.settingsQuery = query;
    tab.applySettingsFilter(root as unknown as HTMLElement);
  };
  search("端口");
  assert.equal(root.classes.has("is-searching"), true);
  assert.equal(a.classes.has("sd-hidden-group"), false);
  assert.equal(b.classes.has("sd-hidden-group"), true);
  assert.equal(a2.classes.has("sd-hidden-section"), true);
  assert.equal(port.classes.has("sd-hidden-setting"), false);
  search("主题");
  assert.equal(a.classes.has("sd-hidden-group"), false);
  assert.equal(a1.classes.has("sd-hidden-section"), true);
  assert.equal(theme.classes.has("sd-hidden-setting"), false);
  search("不存在");
  assert.equal(a.classes.has("sd-hidden-group"), true);
  assert.equal(b.classes.has("sd-hidden-group"), true);
  assert.equal(root.classes.has("has-no-match"), true);
  search("");
  assert.equal(root.classes.has("is-searching"), false);
  assert.equal(root.classes.has("has-no-match"), false);
  assert.equal(a.classes.has("sd-hidden-group"), false);
  assert.equal(b.classes.has("sd-hidden-group"), false);
  assert.equal(a2.classes.has("sd-hidden-section"), false);
  assert.equal(theme.classes.has("sd-hidden-setting"), false);
});
