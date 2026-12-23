/**
 * 启动面冒烟：SedimentPlugin.prototype.onload() 在最小假宿主上必须整体跑通。
 * 此前没有这层覆盖：桩缺 addIcon / Menu，任何一次 onload 里的签名或顺序变化
 * （漏注册视图、漏注册代码块、图标 id 改名）都只能在真机启动时才发现。
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { SedimentPlugin } from "../../src/main";
import { DASHBOARD_VIEW_TYPE } from "../../src/views/dashboard-view";
import { MEMO_VIEW_TYPE } from "../../src/views/memo-view";
import { SEDIMENT_ICON_ID, SEDIMENT_MEMO_ICON_ID } from "../../src/ui/logo";
import { DEFAULT_SETTINGS } from "../../src/types";

/** 桩模块实例（与打包后的 src 共享同一个 require.cache 条目），用来读已注册图标。 */
function stubExports(): Record<string, unknown> {
  const stubPath = path.resolve(process.cwd(), "tests", "obsidian-stub.cjs");
  const stub = require.cache[stubPath]?.exports as Record<string, unknown> | undefined;
  assert.ok(stub, "测试桩模块应已在束加载时被缓存");
  return stub!;
}

interface OnloadHost {
  plugin: SedimentPlugin & Record<string, unknown>;
  views: string[];
  codeBlocks: string[];
  commands: Set<string>;
  ribbons: string[];
  protocols: string[];
  settingTabs: unknown[];
  intervals: number[];
  saved: unknown[];
}

function makeHost(): OnloadHost {
  const views: string[] = [];
  const codeBlocks: string[] = [];
  const commands = new Set<string>();
  const ribbons: string[] = [];
  const protocols: string[] = [];
  const settingTabs: unknown[] = [];
  const intervals: number[] = [];
  const saved: unknown[] = [];

  const vault = {
    configDir: ".obsidian",
    getName: () => "test-vault",
    adapter: {
      exists: async () => false,
      rename: async () => {},
      read: async () => "",
      write: async () => {},
      mkdir: async () => {},
      list: async () => ({ files: [], folders: [] }),
      getFullPath: (p: string) => p,
      getBasePath: () => "/tmp/vault",
    },
    on: (name: string) => ({ name }),
    getMarkdownFiles: () => [],
    getAbstractFileByPath: () => null,
    createFolder: async () => {},
  };

  // 私有方法（preloadLocale 等）必须能通过原型链找到：直接以原型为底造宿主。
  const plugin = Object.create(SedimentPlugin.prototype) as SedimentPlugin & Record<string, unknown>;
  Object.assign(plugin, {
    moduleCommands: new Set<string>(),
    removeCommand: (id: string) => commands.delete(id),
    manifest: { id: "sediment", dir: ".obsidian/plugins/sediment", version: "1.6.1" },
    app: {
      vault,
      workspace: {
        onLayoutReady: (cb: () => void) => cb(),
        getLeavesOfType: () => [],
        getRightLeaf: () => null,
        revealLeaf: () => {},
      },
      metadataCache: { getFileCache: () => null, resolvedLinks: {} },
    },
    loadData: async () => ({
      version: 1,
      settings: {
        ...DEFAULT_SETTINGS,
        profile: "custom",
        customModules: "memo,stats,decor,focus",
        language: "zh",
        // 启动期不绑端口、不轮询文件桥、不写备份：只验证启动面本身。
        agentServerEnabled: false,
        fileBridgeEnabled: false,
        backupEnabled: false,
        lastSeenVersion: "1.6.1",
        agentServerToken: "t".repeat(32),
      },
    }),
    saveData: async (data: unknown) => { saved.push(data); },
    addCommand: (command: { id: string }) => { commands.add(command.id); return command; },
    registerView: (type: string) => { views.push(type); },
    registerMarkdownCodeBlockProcessor: (lang: string) => { codeBlocks.push(lang); },
    registerEvent: () => {},
    registerInterval: (id: number) => { intervals.push(id); return id; },
    registerObsidianProtocolHandler: (name: string) => { protocols.push(name); },
    addRibbonIcon: (icon: string) => { ribbons.push(icon); return { remove() { ribbons.splice(ribbons.indexOf(icon), 1); } }; },
    addSettingTab: (tab: unknown) => { settingTabs.push(tab); },
    addStatusBarItem: () => ({ setText() {}, addClass() {}, removeClass() {}, remove() {} }),
  });

  return { plugin, views, codeBlocks, commands, ribbons, protocols, settingTabs, intervals, saved };
}

test("onload：最小假宿主上完整启动——图标/视图/代码块/命令/协议处理器/设置页全部注册", async () => {
  const host = makeHost();
  const holder = globalThis as unknown as Record<string, unknown>;
  const previousWindow = holder.window;
  // 番茄钟与文件桥按 window 取计时器；测试里必须可清理，否则会留下 1s 轮询。
  holder.window = {
    innerWidth: 1200,
    innerHeight: 900,
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  // 图标注册表由桩模块记录：先记基线，onload 之后再比对新增项。
  const iconsBefore = (stubExports().registeredIcons as string[] | undefined)?.length ?? 0;

  try {
    await host.plugin.onload();

    const icons = (stubExports().registeredIcons as string[] | undefined) ?? [];
    assert.deepEqual(
      icons.slice(iconsBefore),
      [SEDIMENT_ICON_ID, SEDIMENT_MEMO_ICON_ID],
      "两个图标必须按 onload 顺序注册"
    );
    assert.deepEqual(host.views, [DASHBOARD_VIEW_TYPE, MEMO_VIEW_TYPE]);
    assert.deepEqual(host.codeBlocks, ["sediment-heatmap", "sediment-today"]);
    assert.deepEqual(host.ribbons, [SEDIMENT_ICON_ID, SEDIMENT_MEMO_ICON_ID]);
    assert.deepEqual(host.protocols, ["sediment"]);
    assert.equal(host.settingTabs.length, 1, "设置页必须注册");
    for (const id of ["open-dashboard", "open-memos", "quick-memo", "cycle-art-style", "copy-embed-code"]) {
      assert.ok(host.commands.has(id), `命令 ${id} 必须已注册`);
    }
    host.plugin.store.settings.profile = "simple";
    host.plugin.applyModules();
    assert.deepEqual(host.ribbons, [SEDIMENT_ICON_ID]);
    assert.ok(host.commands.has("review-center"));
    for (const id of ["quick-memo", "open-memos", "pomodoro-toggle", "copy-embed-code", "cycle-art-style"]) {
      assert.ok(!host.commands.has(id), id);
    }
    host.plugin.store.settings.profile = "enhanced";
    host.plugin.applyModules();
    assert.ok(host.commands.has("quick-memo"));
    assert.ok(!host.commands.has("pomodoro-toggle"));
    // 启动期不得进入损坏保护（假宿主 loadData 返回合法 v1 数据）。
    assert.equal(host.plugin.store.dataCorrupted, false);
    assert.equal(host.plugin.store.isPersistenceBlocked, false);
  } finally {
    for (const id of host.intervals) clearInterval(id);
    if (previousWindow === undefined) delete holder.window;
    else holder.window = previousWindow;
  }
});
