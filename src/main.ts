import { addIcon, Menu, Notice, Plugin, TFile, WorkspaceSidedock, type WorkspaceLeaf, type WorkspaceParent } from "obsidian";
import { COMMAND_FEATURE, enabled } from "./modules";
import { AgentApi, generateToken } from "./agent/api";
import { AgentServer } from "./agent/server";
import { SemanticIndex } from "./agent/semantic";
import { Store } from "./data/store";
import { MemoManager } from "./features/memo";
import { PomodoroManager } from "./features/pomodoro";
import { TaskManager } from "./features/tasks";
import { FileBridge } from "./features/file-bridge";
import { exportTodayReport, heatmapSvg, parseEmbedOptions, todayLine } from "./features/embed";
import { buildWeeklyReview } from "./features/review";
import { rebuildHistory } from "./features/rebuild";
import { QuickMemoModal } from "./ui/quick-memo-modal";
import { HealthModal } from "./ui/health-modal";
import { ExportModal } from "./ui/export-modal";
import { DiagnosticsModal } from "./ui/diagnostics-modal";
import { McpUninstallModal } from "./ui/mcp-uninstall-modal";
import { SedimentSettingTab } from "./ui/settings-tab";
import { ChangelogModal } from "./ui/changelog-modal";
import { SEDIMENT_ICON_ID, SEDIMENT_ICON_SVG, SEDIMENT_MEMO_ICON_ID, SEDIMENT_MEMO_ICON_SVG } from "./ui/logo";
import { normalizeFolder, ensureFolder } from "./utils/vault";
import { dateKey, isSameLocalDay, startOfWeek } from "./utils/dates";
import {
  DashboardView,
  DASHBOARD_VIEW_TYPE,
  buildArtStyleMenu,
  currentActiveStreak,
  longestActiveStreak,
} from "./views/dashboard-view";
import { MemoView, MEMO_VIEW_TYPE } from "./views/memo-view";
import { Tracker } from "./tracker";
import { localeFromPersisted, resolveLocale, setLocale, t, tf } from "./i18n";
import { appendSvg } from "./utils/dom";

/**
 * 把代码块围栏片段写进剪贴板：命令面板是这两个代码块唯一的界面入口。
 * 不依赖插件实例状态，做成模块级函数——命令回调与单测都不必伪造 `this`。
 */
function copyEmbedCode(kind: "sediment-heatmap" | "sediment-today"): void {
  // 参数写全默认值：粘贴后能直接看到可改的项（parseEmbedOptions 接受 metric / weeks）。
  const snippet =
    kind === "sediment-heatmap"
      ? "```sediment-heatmap\nmetric: contribution\nweeks: 53\n```"
      : "```sediment-today\n```";
  void navigator.clipboard
    .writeText(snippet)
    .then(() => new Notice(tf("已复制 {block} 代码块，粘贴到笔记即可", { block: kind })))
    .catch((error: unknown) => {
      console.error("Sediment: 复制嵌入代码失败", error);
      new Notice(t("复制失败，请手动选择文本"));
    });
}

export class SedimentPlugin extends Plugin {
  store!: Store;
  tracker!: Tracker;
  memos!: MemoManager;
  pomodoro!: PomodoroManager;
  tasks!: TaskManager;
  agentApi!: AgentApi;
  fileBridge!: FileBridge;
  agentServer!: AgentServer;
  semantic!: SemanticIndex;

  async onload(): Promise<void> {
    addIcon(SEDIMENT_ICON_ID, SEDIMENT_ICON_SVG);
    addIcon(SEDIMENT_MEMO_ICON_ID, SEDIMENT_MEMO_ICON_SVG);
    this.store = new Store(this);
    // 启动 Notice 语言顺序：先从持久化数据预读语言，保证 store.load() 生成的
    // 迁移警告按用户语言输出（EN 用户不再看到默认中文提示）。
    await this.preloadLocale();
    await this.store.load();
    await this.store.recoverInterruptedWrites();
    if (this.store.migrationWarning) {
      // 写入被阻塞时启动阶段提示一次，并告知恢复副本位置。
      new Notice(
        this.store.recoveryCopyPath
          ? `${this.store.migrationWarning}\n${tf("恢复副本：{path}", { path: this.store.recoveryCopyPath })}`
          : this.store.migrationWarning
      );
    }
    setLocale(resolveLocale(this.store.settings.language));
    if (this.store.settings.lastSeenVersion !== this.manifest.version) {
      this.store.settings.lastSeenVersion = this.manifest.version;
      await this.store.save();
      new Notice(tf("Sediment 已更新到 v{version}，可在「查看更新记录」中了解变化", { version: this.manifest.version }));
    }
    if (!this.store.settings.agentServerToken) {
      this.store.settings.agentServerToken = generateToken();
      await this.store.save();
    }
    this.tracker = new Tracker(this, this.store);
    this.memos = new MemoManager(this);
    this.pomodoro = new PomodoroManager(this, {}, false);
    this.tasks = new TaskManager(this);
    this.agentApi = new AgentApi(this);
    this.fileBridge = new FileBridge(this);
    this.agentServer = new AgentServer(this);
    this.semantic = new SemanticIndex(this);

    this.registerView(DASHBOARD_VIEW_TYPE, (leaf) => new DashboardView(leaf, this));
    this.registerView(MEMO_VIEW_TYPE, (leaf) => new MemoView(leaf, this));

    this.registerMarkdownCodeBlockProcessor("sediment-heatmap", (source, element) => {
      if (!enabled(this.store.settings, "stats")) return;
      const options = parseEmbedOptions(source);
      appendSvg(element.createDiv({ cls: "sd-embed" }), heatmapSvg(this.store, options));
    });
    this.registerMarkdownCodeBlockProcessor("sediment-today", (_source, element) => {
      if (!enabled(this.store.settings, "stats")) return;
      element.createDiv({ cls: "sd-embed-today", text: todayLine(this.store) });
    });

    // 启动对账必须等 Obsidian 文件索引就绪：onload 阶段 getAbstractFileByPath
    // 可能返回 null，把目标仍在的待审写入误标为 stale（界面显示「目标已删除/移动」）。
    // 实测：重启后 4 秒才落盘 data.json，正是这里误标后触发的延迟保存。
    this.app.workspace.onLayoutReady(() => {
      this.store.reconcilePending((path) => this.app.vault.getAbstractFileByPath(path) !== null);
    });

    // Agent 通过 MCP 写入笔记后，自动刷新看板与速记面板。
    const vault = this.app.vault;
    const onVaultChange = (path: string): void => {
      // 单文件增量更新语义索引，避免大库每次改动全量重建（内部按队列串行，不阻塞事件）。
      if (enabled(this.store.settings, "semantic")) void this.semantic.invalidatePath(path);
      if (enabled(this.store.settings, "tasks")) this.tasks.invalidate(path);
      this.scheduleRefresh(path);
    };
    this.registerEvent(vault.on("create", (file) => onVaultChange(file.path)));
    this.registerEvent(vault.on("modify", (file) => {
      // 挂起期间目标内容被改 → 标记失效，与采纳前的哈希复验同口径。
      void this.store.markPendingWritesChanged([file.path]);
      onVaultChange(file.path);
    }));
    this.registerEvent(
      vault.on("delete", (file) => {
        this.store.markPendingWritesStale([file.path]);
        onVaultChange(file.path);
      })
    );
    this.registerEvent(
      vault.on("rename", (file, oldPath) => {
        this.store.markPendingWritesStale([oldPath]);
        onVaultChange(file.path);
        onVaultChange(oldPath);
      })
    );

    await this.agentServer.applySettings();
    this.fileBridge.applySettings();

    this.registerObsidianProtocolHandler("sediment", (params) => {
      void this.handleProtocol(params);
    });

    this.addRibbonIcon(SEDIMENT_ICON_ID, t("Sediment：看板"), () => {
      void this.activateView(DASHBOARD_VIEW_TYPE);
    });

    this.applyModules();
    this.addSettingTab(new SedimentSettingTab(this.app, this));
  }

  /**
   * 预读持久化语言：data.json 读失败（损坏/权限/磁盘错误）不能阻断插件启动，
   * 回退默认语言后继续走 store.load()——那里的数据错误路径照旧自己处理，
   * 这里只负责不让「读一次语言」把整个 onload 炸掉。
   */
  private async preloadLocale(): Promise<void> {
    try {
      setLocale(localeFromPersisted(await this.loadData()));
    } catch (error) {
      console.error("Sediment: 预读语言失败，回退默认语言", error);
      setLocale(localeFromPersisted(undefined));
    }
  }

  /** 集中注册全部命令，避免 onload 过长。 */
  private moduleCommands = new Set<string>();
  private memoRibbon?: HTMLElement;
  private tracking?: boolean;
  private semanticEnabled = false;

  applyModules(): void {
    const settings = this.store.settings;
    this.tasks.invalidate();
    const track = enabled(settings, "stats");
    if (this.tracking !== track) {
      this.tracking = track;
      if (track) this.tracker.startDeferred();
      else this.tracker.stop();
    }
    this.pomodoro.setActive(enabled(settings, "focus"));
    const semantic = enabled(settings, "semantic");
    if (semantic !== this.semanticEnabled) {
      this.semanticEnabled = semantic;
      this.semantic.invalidate();
    }
    const memo = enabled(settings, "memo");
    if (memo && !this.memoRibbon) {
      this.memoRibbon = this.addRibbonIcon(SEDIMENT_MEMO_ICON_ID, t("Sediment：速记"), () => {
        if (enabled(this.store.settings, "memo")) void this.activateView(MEMO_VIEW_TYPE);
      });
    }
    if (this.memoRibbon && !memo) {
      this.memoRibbon.remove();
      this.memoRibbon = undefined;
    }
    this.registerCommands();
  }

  private registerCommands(): void {
    const add = (command: import("obsidian").Command) => {
      const key = COMMAND_FEATURE[command.id];
      if (key && !enabled(this.store.settings, key)) {
        if (this.moduleCommands.delete(command.id)) this.removeCommand(command.id);
        return;
      }
      if (this.moduleCommands.has(command.id)) return;
      this.addCommand(command);
      this.moduleCommands.add(command.id);
    };
    add({
      id: "review-center",
      name: t("审计中心"),
      callback: () => void this.activateView(DASHBOARD_VIEW_TYPE).then(() => {
        for (const leaf of this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)) {
          if (leaf.view instanceof DashboardView) leaf.view.openAudit();
        }
      }),
    });
    add({
      id: "open-dashboard",
      name: t("打开看板"),
      callback: () => void this.activateView(DASHBOARD_VIEW_TYPE),
    });
    add({
      id: "open-memos",
      name: t("打开速记面板"),
      callback: () => void this.activateView(MEMO_VIEW_TYPE),
    });
    add({
      id: "quick-memo",
      name: t("记一条速记"),
      callback: () =>
        new QuickMemoModal(this.app, (text, tags) => this.memos.add(text, tags)).open(),
    });
    add({
      id: "weekly-review",
      name: t("生成本周工作复盘"),
      callback: () =>
        void this.generateReview().catch((error) => {
          console.error("Sediment: 生成周复盘失败", error);
          new Notice(tf("生成周复盘失败：{error}", { error: error instanceof Error ? error.message : String(error) }));
        }),
    });
    add({
      id: "pomodoro-toggle",
      name: t("开始 / 暂停专注计时"),
      callback: () => this.pomodoro.toggle(),
    });
    add({
      id: "pomodoro-skip",
      name: t("跳过当前专注 / 休息"),
      callback: () => this.pomodoro.skip(),
    });
    add({
      id: "snapshot-open-tasks",
      name: t("记录今日遗留待办到日记"),
      callback: () =>
        void this.tasks.snapshot().then((count) => {
          new Notice(count > 0 ? tf("已记录 {n} 条遗留待办", { n: count }) : t("没有遗留待办"));
        }),
    });
    add({
      id: "export-today-report",
      name: t("导出今日战报图片"),
      callback: () => {
        const today = dateKey(new Date());
        const day = this.store.getDay(today);
        // 导出是用户自己的动作：数据全部直读 store，不走 agentApi，
        // 否则关掉「允许读取」后用户点导出也会被 Agent 读门禁挡成 403。
        exportTodayReport({
          date: today,
          contribution: day.contribution,
          words: day.wordsAdded,
          streak: currentActiveStreak((key) => this.store.getDay(key)),
          longest: longestActiveStreak(Object.keys(this.store.data.days), (key) => this.store.getDay(key)),
          memos: this.store.data.memos.filter((memo) => memo.date === today).length,
          agentCalls: this.store.data.toolCalls.filter((call) => isSameLocalDay(call.time, today)).length,
        });
      },
    });
    add({
      id: "backup-data",
      name: t("备份统计数据到库内"),
      callback: () =>
        void this.store.backupData(true).then((count) => {
          new Notice(count > 0 ? t("数据已备份到库内") : t("备份失败，请检查设置中的备份目录"));
        }).catch((error) => {
          console.error("Sediment: 备份失败", error);
          new Notice(t("备份失败，请检查设置中的备份目录"));
        }),
    });
    add({
      id: "rebuild-history",
      name: t("重建历史统计（按笔记日期补齐空日期）"),
      callback: () =>
        void rebuildHistory(this.store, this.app.vault).then((result) => {
          this.refreshViews();
          const base =
            result.filledDays > 0
              ? tf("已扫描 {scanned} 篇笔记，补齐 {days} 天（{notes} 篇 / {words} 词）", {
                  scanned: result.scanned,
                  days: result.filledDays,
                  notes: result.notes,
                  words: result.words,
                })
              : tf("扫描了 {scanned} 篇笔记，没有需要补齐的空日期", { scanned: result.scanned });
          new Notice(
            result.skipped > 0
              ? `${base} · ${tf("跳过 {n} 篇读取失败的笔记", { n: result.skipped })}`
              : base
          );
        }).catch((error) => {
          console.error("Sediment: 重建历史失败", error);
          new Notice(tf("重建历史失败：{error}", { error: error instanceof Error ? error.message : String(error) }));
        }),
    });
    add({
      id: "note-health",
      name: t("扫描笔记健康度（孤儿/断链/久未更新）"),
      callback: () => new HealthModal(this.app, this).open(),
    });
    add({
      id: "export-data",
      name: t("导出数据（CSV/JSON，默认脱敏）"),
      callback: () => new ExportModal(this.app, this).open(),
    });
    add({
      id: "uninstall-mcp",
      name: t("一键卸载 MCP 接入"),
      callback: () => new McpUninstallModal(this).open(),
    });
    add({
      id: "show-diagnostics",
      name: t("查看诊断日志"),
      callback: () => new DiagnosticsModal(this.app, this.store.data.diagnostics).open(),
    });
    add({
      id: "show-changelog",
      name: t("查看更新记录"),
      callback: () => new ChangelogModal(this.app).open(),
    });
    add({
      id: "cycle-art-style",
      name: t("切换看板画风"),
      callback: () => {
        if (!this.store.settings.multiArtStyle) {
          new Notice(t("多画风为实验性功能，请在设置中开启"));
          return;
        }
        // 与看板页脚共用同一套直选菜单：命令面板不再循环切换，交互与页脚保持一致。
        buildArtStyleMenu(this, () => this.refreshViews()).showAtPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 3,
        });
      },
    });
    add({
      id: "copy-embed-code",
      name: t("复制嵌入代码"),
      callback: () => {
        // 两个代码块此前没有任何界面入口：命令面板里直接给出可粘贴的围栏片段。
        const menu = new Menu();
        menu.addItem((item) => {
          item.setTitle(t("热力图嵌入代码")).onClick(() => copyEmbedCode("sediment-heatmap"));
        });
        menu.addItem((item) => {
          item.setTitle(t("今日快照嵌入代码")).onClick(() => copyEmbedCode("sediment-today"));
        });
        menu.showAtPosition({ x: window.innerWidth / 2, y: window.innerHeight / 3 });
      },
    });
  }

  private serverRestartTimer: number | null = null;
  private refreshTimer: number | null = null;
  /** 视图打开进行中标记：合并连发的 activateView，避免各建一个 leaf。 */
  private activatingView = false;

  onunload(): void {
    if (this.serverRestartTimer !== null) window.clearTimeout(this.serverRestartTimer);
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.tracker?.stop();
    if (this.store && enabled(this.store.settings, "focus")) this.pomodoro?.shutdown();
    this.fileBridge?.stop();
    // Plugin.onunload 约定 void；异步收尾放到独立方法，按顺序关 HTTP 再冲刷保存。
    // 显式接住拒绝：卸载阶段没有调用方，未处理的 rejection 既查不到也救不回数据。
    void this.shutdown().catch((error) => console.error("Sediment: 卸载收尾失败", error));
  }

  private async shutdown(): Promise<void> {
    try {
      await this.agentServer?.stop();
    } finally {
      // 停服务失败也必须冲刷保存：卸载阶段没有第二次落盘机会。
      await this.store.flush();
    }
  }

  async saveSettings(): Promise<void> {
    await this.store.save();
    this.fileBridge?.applySettings();
    if (this.serverRestartTimer !== null) window.clearTimeout(this.serverRestartTimer);
    this.serverRestartTimer = window.setTimeout(() => {
      this.serverRestartTimer = null;
      void this.agentServer.applySettings();
    }, 600);
  }

  /** obsidian://sediment?action=memo&text=...&tags=...&open=1
   *  外部网页可拉起，因此速记写入默认关闭且限制长度；只有 open=1 才打开面板。 */
  private async handleProtocol(params: Record<string, string>): Promise<void> {
    const action = (params.action ?? "").toLowerCase();
    if (action === "memo" && params.text) {
      if (!enabled(this.store.settings, "memo") || !this.store.settings.enableProtocolMemo) return;
      const text = params.text.slice(0, 2000).trim();
      if (!text) return;
      const tags = (params.tags ?? "")
        .slice(0, 200)
        .split(/[,\s]+/)
        .map((tag) => tag.replace(/^#/, ""))
        .filter(Boolean)
        .slice(0, 10);
      try {
        await this.memos.add(text, tags);
        if (params.open === "1") await this.activateView(MEMO_VIEW_TYPE);
      } catch (error) {
        new Notice(tf("外部协议写入失败：{error}", {
          error: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }
    if (action === "dashboard" || action === "open") {
      await this.activateView(DASHBOARD_VIEW_TYPE);
    }
  }

  refreshViews(soft = false): void {
    for (const leaf of this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)) {
      const view = leaf.view as DashboardView;
      // 自动刷新（写笔记触发）不打断正在输入的用户；手动刷新仍走完整 render。
      if (soft && view.isEditing()) continue;
      view.render();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(MEMO_VIEW_TYPE)) {
      const view = leaf.view as MemoView;
      if (soft && enabled(this.store.settings, "memo")) view.refreshContent();
      else view.render();
    }
  }

  /** Agent 写入知识库/速记后自动刷新面板，保留用户正在输入的内容。 */
  private scheduleRefresh(path: string): void {
    const folders = [
      normalizeFolder(this.store.settings.knowledgeFolder),
      normalizeFolder(this.store.settings.workLogFolder),
      normalizeFolder(this.store.settings.dailyNoteFolder),
    ].filter((folder) => folder.length > 0);
    if (!folders.some((folder) => path.startsWith(`${folder}/`))) return;
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refreshViews(true);
    }, 1000);
  }

  private async activateView(type: string): Promise<void> {
    // 双击图标/命令连发时，两次调用会各建一个 leaf；这里合并为一次进行中的打开。
    if (this.activatingView) return;
    this.activatingView = true;
    try {
      await this.openView(type);
    } finally {
      this.activatingView = false;
    }
  }

  private async openView(type: string): Promise<void> {
    const workspace = this.app.workspace;
    let leaf: WorkspaceLeaf | null = null;
    for (const candidate of workspace.getLeavesOfType(type)) {
      const side = this.isSideLeaf(candidate);
      if (type === DASHBOARD_VIEW_TYPE && side) {
        // 旧版把看板开在了右侧栏，关掉它，改到主区重新开一个。
        candidate.detach();
        continue;
      }
      if (leaf) {
        // 同类视图只保留一个 leaf：看板与速记都清理重复实例。
        candidate.detach();
        continue;
      }
      leaf = candidate;
    }
    if (!leaf) {
      // 看板始终用 root split 的新标签页；速记才放右侧栏。
      leaf =
        type === MEMO_VIEW_TYPE
          ? workspace.getRightLeaf(false) ?? workspace.getLeaf(true)
          : workspace.getLeaf(true);
    }
    await leaf.setViewState({ type, active: true });
    // revealLeaf 是 Obsidian 官方推荐的激活方式：会正确展开侧栏并聚焦。
    // 旧版用 setActiveLeaf 在右侧栏场景下可能不生效或抛错（表现为点击图标没反应）。
    await workspace.revealLeaf(leaf);
  }

  private isSideLeaf(leaf: WorkspaceLeaf): boolean {
    let parent = leaf.parent as unknown as WorkspaceParent | null;
    while (parent) {
      if (parent instanceof WorkspaceSidedock) return true;
      parent = (parent as { parent?: WorkspaceParent | null }).parent ?? null;
    }
    return false;
  }

  private async generateReview(): Promise<void> {
    const markdown = buildWeeklyReview(this.store, new Date());
    const weekStart = startOfWeek(new Date(), this.store.settings.weekStart);
    const folder = normalizeFolder(this.store.settings.reviewFolder);
    await ensureFolder(this.app.vault, folder);

    const name = `复盘 ${dateKey(weekStart)}.md`;
    const path = folder ? `${folder}/${name}` : name;
    const existing = this.app.vault.getAbstractFileByPath(path);

    let file: TFile;
    if (existing instanceof TFile) {
      const previous = await this.app.vault.read(existing);
      // 周复盘去重：文件已含本周区间标题则不再追加，直接打开已有复盘。
      const weekHeading = markdown.split("\n", 1)[0];
      if (previous.includes(weekHeading)) {
        await this.app.workspace.getLeaf(true).openFile(existing);
        new Notice(t("本周复盘已存在"));
        return;
      }
      await this.app.vault.modify(existing, `${previous.trimEnd()}\n\n---\n\n${markdown}`);
      file = existing;
    } else {
      file = await this.app.vault.create(path, markdown);
    }

    await this.app.workspace.getLeaf(true).openFile(file);
    new Notice(t("周复盘已生成并打开"));
  }
}

export default SedimentPlugin;
