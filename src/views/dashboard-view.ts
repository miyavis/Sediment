import { ItemView, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { enabled } from "../modules";
import { renderModules } from "../ui/modules-panel";
import { ReviewCenter } from "../ui/review-center";
import type { SedimentPlugin } from "../main";
import { ChangelogModal } from "../ui/changelog-modal";
import { PosterModal } from "../ui/poster-modal";
import { confirmAction } from "../ui/confirm-modal";
import { addDays, dateKey, lastNDays, parseKey } from "../utils/dates";
import { METRICS, isActiveDay, type MetricKey } from "../types";
import { currentActiveStreak, longestActiveStreak } from "../features/streak";
import type { TaskItem } from "../features/tasks";
import { SEDIMENT_ICON_ID, SEDIMENT_LOGO_SVG } from "../ui/logo";
import { t, tf } from "../i18n";
import { normalizeFolder } from "../utils/vault";
import { appendSvg, setSvg } from "../utils/dom";
import { TABS, type RangeKey, type TabKey } from "./dashboard/constants";
import { filterAgentTasks, pendingReviewChanges, reviewBadgeCount } from "./dashboard/review-queue";
import { paintAgentStatus, renderAgentHub } from "./dashboard/sections/agent";
import { renderInsights } from "./dashboard/sections/insights";
import { openSedimentSettings, renderToday } from "./dashboard/sections/today";
import { scanAgentState, type AgentScan } from "./dashboard/scan-cache";

export const DASHBOARD_VIEW_TYPE = "sediment-dashboard";

/** 渲染前兜底去重：同一笔记行或同一 Agent 速记只保留一条。 */
export function dedupeTasks(items: TaskItem[]): TaskItem[] {
  const unique = new Map<string, TaskItem>();
  for (const task of items) {
    const key = task.path ? `${task.path}:${task.line}` : `memo:${task.memoId ?? task.text}`;
    if (!unique.has(key)) unique.set(key, task);
  }
  return [...unique.values()];
}

/**
 * 「连续」口径的唯一实现在 features/streak：看板徽章、战报导出与 Agent 的 getToday 共用。
 * 这里只做转出口，避免调用方为了一个纯函数把整个看板视图拉进依赖链。
 */
export { currentActiveStreak, longestActiveStreak } from "../features/streak";

/**
 * 画风直选菜单的构建器：看板页脚与命令面板共用，命令面板不再循环切换
 * （循环切换要点几次才知道落到哪个画风，且与页脚交互不一致）。
 */
export function buildArtStyleMenu(plugin: SedimentPlugin, onApplied?: () => void): Menu {
  const styles = [
    { key: "lake", label: t("像素湖面") },
    { key: "ink", label: t("水墨山水") },
    { key: "city", label: t("像素城市") },
  ] as const;
  const menu = new Menu();
  for (const style of styles) {
    menu.addItem((item) => {
      item
        .setTitle(style.label)
        .setChecked(plugin.store.settings.artStyle === style.key)
        .onClick(() => {
          plugin.store.settings.artStyle = style.key;
          void plugin.saveSettings();
          onApplied?.();
        });
    });
  }
  return menu;
}

/** 三段式主看板：审核 / 今日 / 知识地层。
 *  页签渲染逻辑位于 dashboard/sections/，本类保留生命周期与跨页签共享的辅助方法。 */
let dashboardPanelSeq = 0;

export class DashboardView extends ItemView {
  /** 默认落在审核页：这是审计层产品的主角（待审队列 + 连接状态 + 写入审查 / 变更时间线），统计后置。 */
  tab: TabKey = "agent";
  private reviewCenter: ReviewCenter;

  openAudit(): void {
    this.tab = "agent";
    this.reviewCenter.reset();
    this.render();
  }

  private visibleTabs() {
    const s = this.plugin.store.settings;
    return TABS.filter(([key]) => {
      if (key === "today") return enabled(s, "focus") || enabled(s, "memo") || enabled(s, "tasks") || enabled(s, "logs") || enabled(s, "stats");
      if (key === "insights") return enabled(s, "insights");
      return true;
    });
  }
  metric: MetricKey = "contribution";
  range: RangeKey = "1y";
  trendTab: "writing" | "changes" | "time" | "source" = "writing";
  rhythmTab: "matrix" | "hours" = "matrix";
  rhythmActiveOnly = true;
  foldersExpanded = false;
  insightsExpanded = false;
  /** 附属热力图折叠状态：重渲染（切指标/选日期）后保持展开。 */
  strataHeatmapOpen = false;
  insightsSection: "strata" | "trend" | "folders" | "wheel" | "fingerprint" | "moon" | "review" = "strata";
  selected: string | null = null;
  posterMonth = new Date().getMonth();
  bannerEl: HTMLElement | null = null;
  /** 每个视图实例唯一的 tabpanel id，供页签 aria-controls 指向。 */
  private readonly panelId = `sd-dashboard-panel-${++dashboardPanelSeq}`;
  heatTooltip: HTMLElement | null = null;
  unsubscribePomodoro: (() => void) | null = null;
  lastRenderedTab: TabKey | null = null;
  hasRendered = false;
  scrollRestoreToken = 0;
  pendingFocusDate: string | null = null;
  /** 待办超过 30 条时由「还有 N 条」展开，重渲染后保持。 */
  tasksExpanded = false;
  /** 待审写入分页：默认 20 条，点「再显示」按 20 递增，重渲染后保持。 */
  pendingShown = 20;
  /** 同一页签复用扫描结果，文件、元数据或知识目录变更时失效。 */
  private agentScanCache: AgentScan | null = null;

  /** 用户正在看板内输入时不自动重绘，避免写日记/速记时丢焦点。 */
  isEditing(): boolean {
    const active = activeDocument.activeElement;
    if (!active || !this.contentEl.contains(active)) return false;
    return active.instanceOf(window.HTMLInputElement) || active.instanceOf(window.HTMLTextAreaElement) ||
      (active as HTMLElement).isContentEditable === true;
  }

  /** 徽章与工坊各卡共用同一次全库扫描。 */
  agentScan(): AgentScan {
    if (this.agentScanCache?.folder !== normalizeFolder(this.plugin.store.settings.knowledgeFolder)) {
      this.agentScanCache = scanAgentState(this.plugin);
    }
    return this.agentScanCache;
  }

  constructor(leaf: WorkspaceLeaf, public plugin: SedimentPlugin) {
    super(leaf);
    this.reviewCenter = new ReviewCenter(plugin);
    this.metric = plugin.store.settings.heatmapMetric;
  }

  getViewType(): string {
    return DASHBOARD_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("Sediment 看板");
  }

  getIcon(): string {
    return SEDIMENT_ICON_ID;
  }

  async onOpen(): Promise<void> {
    this.render();
    // 元数据/文件变化时失效扫描缓存：徽章与工坊卡片仍在下次渲染拿到最新草稿。
    const invalidateScan = (): void => {
      this.agentScanCache = null;
      this.heatNotesCache = null;
    };
    this.registerEvent(this.app.metadataCache.on("changed", invalidateScan));
    this.registerEvent(this.app.vault.on("create", invalidateScan));
    this.registerEvent(this.app.vault.on("modify", invalidateScan));
    this.registerEvent(this.app.vault.on("delete", invalidateScan));
    this.registerEvent(this.app.vault.on("rename", invalidateScan));
    this.registerDomEvent(this.containerEl.ownerDocument, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape") this.hideHeatTooltip();
    });
    this.registerInterval(window.setInterval(() => this.updateBanner(), 60_000));
    this.registerInterval(window.setInterval(() => this.refreshAgentStatusCard(), 30_000));
    this.unsubscribePomodoro = this.plugin.pomodoro.subscribe(() => this.updatePomodoroButton());
  }

  async onClose(): Promise<void> {
    this.unsubscribePomodoro?.();
    this.hideHeatTooltip();
  }

  render(): void {
    // 重渲染会移除悬停格，不会触发 mouseleave；先收起 tooltip，避免残留在 body 上。
    this.hideHeatTooltip();
    const root = this.contentEl;
    if (!this.visibleTabs().some(([key]) => key === this.tab)) this.tab = "agent";
    // 切页签时丢弃扫描缓存；同页签重渲染复用，避免非 Agent 页每次全库扫描。
    if (this.lastRenderedTab !== null && this.lastRenderedTab !== this.tab) this.agentScanCache = null;
    const rerender = this.hasRendered;
    const scroller = this.scrollParent(root) ?? this.fallbackScroller();
    const sameTab = this.lastRenderedTab === this.tab;
    const scrollTop = sameTab && scroller ? scroller.scrollTop : 0;
    root.empty();
    root.addClass("sd-dashboard");
    root.toggleClass("is-rerender", rerender);
    root.setAttribute("data-density", this.plugin.store.settings.layoutDensity);
    root.toggleClass("is-reduced-motion", this.plugin.store.settings.reducedMotion);
    root.setAttribute("data-tab", this.tab);
    // 与页签的 aria-controls 对应；同一视图内只有一个面板，切页签时更新 aria-labelledby。
    root.setAttribute("role", "tabpanel");
    root.setAttribute("id", this.panelId);
    root.setAttribute("aria-labelledby", `sd-tab-${this.tab === "insights" ? "today" : this.tab}`);
    this.renderHeader(root);

    if (this.tab === "today" || this.tab === "insights") {
      const sub = root.createDiv({ cls: "sd-work-switch" });
      for (const [key,label] of this.visibleTabs()) {
        if (key !== "today" && key !== "insights") continue;
        sub.createEl("button", { text: t(label), cls: key === this.tab ? "is-current" : "" }).onclick = () => {
          this.tab = key;
          this.render();
        };
      }
    }
    if (this.tab === "today") renderToday(this, root);
    else if (this.tab === "insights") renderInsights(this, root);
    else if (this.tab === "clients") renderAgentHub(this, root);
    else if (this.tab === "modules") renderModules(root.createDiv({ cls: "sd-body sd-module-panel" }), this.plugin);
    else this.reviewCenter.render(this, root.createDiv({ cls: "sd-body" }));
    // 页脚统一在 render() 末尾渲染，三个页签（含今日页）都有；section 内不再各自调用。
    this.renderFooter(root);
    this.lastRenderedTab = this.tab;

    // 同页签刷新保留滚动位置；切换页签则回到顶部。用户若主动滚动，取消这次恢复。
    this.hasRendered = true;
    if (scroller) {
      const token = ++this.scrollRestoreToken;
      // 用户（或输入设备）在恢复窗口内主动滚动时立即放弃恢复，不被两帧后的回写拉回。
      scroller.addEventListener("scroll", () => { this.scrollRestoreToken += 1; }, { once: true, passive: true });
      window.requestAnimationFrame(() => {
        if (token !== this.scrollRestoreToken) return;
        scroller.scrollTop = scrollTop;
        window.requestAnimationFrame(() => {
          if (token === this.scrollRestoreToken) scroller.scrollTop = scrollTop;
        });
      });
    }
    if (this.pendingFocusDate) {
      const target = root.querySelector<HTMLElement>(
        `.sd-cell[data-date="${this.pendingFocusDate}"]`
      );
      this.pendingFocusDate = null;
      target?.focus();
    }
  }

  /** 找到看板真正滚动的祖先容器（Obsidian 的 .view-content）。 */
  scrollParent(el: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = el;
    while (node) {
      const style = window.getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
      node = node.parentElement;
    }
    return null;
  }

  fallbackScroller(): HTMLElement | null {
    return this.containerEl.closest(".view-content") ?? this.containerEl.parentElement;
  }

  /** 平滑滚动到目标，并为吸顶导航预留偏移。 */
  scrollToElement(target: HTMLElement, align: ScrollLogicalPosition = "start"): void {
    this.scrollRestoreToken += 1;
    target.scrollIntoView({ behavior: "smooth", block: align });
  }

  activeDaysCount(): number {
    return Object.values(this.plugin.store.data.days).filter((day) => isActiveDay(day)).length;
  }

  /** 数据不足 14 天时，折线/柱状图默认聚焦最近 14 天，避免最右侧一根细线。 */
  chartKeys(): string[] {
    const keys = this.rangeKeys();
    return this.activeDaysCount() < 14 ? keys.slice(-14) : keys;
  }

  rangeKeys(): string[] {
    const today = new Date();
    if (this.range === "7d") return lastNDays(7, today);
    if (this.range === "30d") return lastNDays(30, today);
    if (this.range === "90d") return lastNDays(90, today);
    if (this.range === "ytd") {
      const keys: string[] = [];
      for (let day = new Date(today.getFullYear(), 0, 1); day <= today; day = addDays(day, 1)) {
        keys.push(dateKey(day));
      }
      return keys;
    }
    return lastNDays(365, today);
  }

  currentStreak(): number {
    return currentActiveStreak((key) => this.plugin.store.getDay(key));
  }

  longestStreak(): number {
    return longestActiveStreak(Object.keys(this.plugin.store.data.days), (key) =>
      this.plugin.store.getDay(key)
    );
  }

  metricLabel(): string {
    const label = METRICS.find((metric) => metric.key === this.metric)?.label;
    return label ? t(label) : this.metric;
  }

  shortMetric(key: string): string {
    const names: Record<string, string> = {
      contribution: "贡献",
      wordsAdded: "新增词",
      activeMinutes: "活跃",
      focusMinutes: "专注",
      notesCreated: "新笔记",
      tasksCompleted: "任务",
    };
    return names[key] ? t(names[key]) : key;
  }

  moonGlyph(date: Date): string {
    const synodic = 29.530588853 * 86400000;
    const known = new Date(2000, 0, 6, 18, 14).getTime();
    const phase = ((((date.getTime() - known) / synodic) % 1) + 1) % 1;
    if (phase < 0.03 || phase > 0.97) return "🌑";
    if (phase < 0.22) return "🌒";
    if (phase < 0.28) return "🌓";
    if (phase < 0.47) return "🌔";
    if (phase < 0.53) return "🌕";
    if (phase < 0.72) return "🌖";
    if (phase < 0.78) return "🌗";
    return "🌘";
  }

  /** 热力图 tooltip 的笔记列表缓存：避免每划过一格就全库扫描。 */
  private heatNotesCache: { at: number; byDate: Map<string, string[]> } | null = null;

  private heatNotesFor(key: string): string[] {
    const now = Date.now();
    if (!this.heatNotesCache || now - this.heatNotesCache.at > 60_000) {
      const byDate = new Map<string, string[]>();
      for (const file of this.plugin.app.vault.getMarkdownFiles()) {
        // 只看文件名：放在日期目录里的笔记不应被算成那一天的产出。
        const match = file.basename.match(/\d{4}-\d{2}-\d{2}/);
        if (!match) continue;
        const list = byDate.get(match[0]) ?? [];
        if (list.length < 4) list.push(file.basename);
        byDate.set(match[0], list);
      }
      this.heatNotesCache = { at: now, byDate };
    }
    return this.heatNotesCache.byDate.get(key) ?? [];
  }

  showHeatTooltip(event: MouseEvent, key: string): void {
    this.hideHeatTooltip();
    const doc = this.containerEl.ownerDocument;
    const day = this.plugin.store.getDay(key);
    const tip = doc.body.createDiv({ cls: "sd-heat-tooltip" });
    tip.createDiv({ cls: "sd-tip-date", text: key });
    tip.createDiv({
      cls: "sd-tip-metric",
      text:
        tf("贡献 {c} 分 · 新增 {w} 字", { c: day.contribution, w: day.wordsAdded }) +
        (day.aiWordsAdded > 0 ? tf("（AI {n}）", { n: day.aiWordsAdded }) : ""),
    });
    const notes = this.heatNotesFor(key);
    if (notes.length > 0) tip.createDiv({ cls: "sd-tip-notes", text: tf("笔记：{list}", { list: notes.join(t("、")) }) });
    const memos = this.plugin.store.data.memos.filter((memo) => memo.date === key).slice(0, 2);
    if (memos.length > 0) tip.createDiv({ cls: "sd-tip-notes", text: tf("速记：{list}", { list: memos.map((memo) => memo.text).join(" / ") }) });
    this.heatTooltip = tip;
    this.moveHeatTooltip(event);
  }

  moveHeatTooltip(event: MouseEvent): void {
    if (!this.heatTooltip) return;
    this.heatTooltip.setCssStyles({
      left: `${event.clientX + 14}px`,
      top: `${event.clientY + 14}px`,
    });
  }

  hideHeatTooltip(): void {
    this.heatTooltip?.remove();
    this.heatTooltip = null;
  }

  renderHeader(root: HTMLElement): void {
    this.bannerEl = null;
    if (enabled(this.plugin.store.settings, "decor")) {
      const banner = root.createDiv({ cls: "sd-banner" });
      banner.setAttribute("aria-hidden", "true");
      appendSvg(banner, this.bannerSvg());
      this.bannerEl = banner;
    }

    const bar = root.createDiv({ cls: "sd-navbar" });
    const brand = bar.createDiv({ cls: "sd-brand" });
    appendSvg(brand, SEDIMENT_LOGO_SVG);
    brand.createSpan({ text: "SEDIMENT" });
    const tabs = bar.createDiv({ cls: "sd-tabs", attr: { role: "tablist", "aria-label": t("主页签") } });
    const buttons: HTMLButtonElement[] = [];
    for (const [key, original] of this.visibleTabs()) {
      if (key === "insights" && this.visibleTabs().some(([id]) => id === "today")) continue;
      const label = key === "today" || key === "insights" ? "工作空间" : original;
      const active = key === this.tab || (key === "today" && this.tab === "insights");
      const button = tabs.createEl("button", {
        cls: `sd-tab ${active ? "is-active" : ""}`,
        text: t(label),
        attr: {
          role: "tab", "aria-label": t(label), title: t(label),
          id: `sd-tab-${key === "insights" ? "today" : key}`,
          "aria-selected": active ? "true" : "false",
          "aria-controls": this.panelId,
          // roving tabindex：只有当前页签可 Tab 聚焦，其余用方向键移动。
          tabindex: active ? "0" : "-1",
        },
      });
      const icon = button.createSpan({ attr: { "aria-hidden": "true" } });
      setIcon(icon, { agent: "shield-check", clients: "bot", modules: "blocks", today: "layout-dashboard", insights: "layers" }[key]);
      button.prepend(icon);
      buttons.push(button);
      if (key === "agent") {
        const badge = reviewBadgeCount({
          drafts: this.agentScanCache?.drafts.length ?? 0,
          changes: pendingReviewChanges(
            this.plugin.store.data.toolCalls,
            this.plugin.store.data.reviewedChanges
          ).length,
          pendingWrites: (this.plugin.store.data.pendingWrites ?? []).length,
        });
        if (badge > 0) {
          button.createSpan({ cls: "sd-tab-badge", text: String(badge) });
          button.setAttribute("aria-label", `${t(label)} · ${tf("待审 {n} 项", { n: badge })}`);
        }
      }
      button.onclick = () => {
        this.tab = key;
        this.render();
      };
      button.onkeydown = (event: KeyboardEvent) => {
        const index = buttons.indexOf(button);
        let next = -1;
        if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + buttons.length) % buttons.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = buttons.length - 1;
        if (next < 0) return;
        event.preventDefault();
        buttons[next]?.focus();
      };
    }
    const actions = bar.createDiv({ cls: "sd-nav-actions" });
    const port = this.plugin.agentServer.listeningPort;
    actions.createSpan({ cls: port ? "sd-connection is-online" : "sd-connection", text: port ? t("在线") : t("未连接") });
    const settings = actions.createEl("button", { cls: "sd-review-launcher", attr: { "aria-label": t("设置") } });
    setIcon(settings.createSpan({ attr: { "aria-hidden": "true" } }), "settings");
    settings.createSpan({ text: t("设置") });
    settings.onclick = () => openSedimentSettings(this);
    const refresh = actions.createEl("button", {
      cls: "sd-refresh",
      attr: { "aria-label": t("刷新视图"), title: t("重新渲染当前看板（数据已由后台自动更新）") },
    });
    setIcon(refresh, "refresh-cw");
    refresh.onclick = () => { this.agentScanCache = null; this.heatNotesCache = null; this.render(); };
  }

  /** 待办卡。agentOnly=true 时只渲染 Agent 委派子集（审核队列契约），今日页仍合并今日/遗留/Agent。 */
  renderTasksCard(root: HTMLElement, agentOnly = false): void {
    const card = root.createDiv({ cls: "sd-card sd-tasks" });
    card.createDiv({
      cls: "sd-card-title",
      text: agentOnly ? t("Agent 待办") : enabled(this.plugin.store.settings, "agentTasks") ? t("待办 · 今日 / 遗留 / 未来 / Agent") : t("待办管理"),
    });
    if (!agentOnly) {
      card.createDiv({
        cls: "sd-card-sub",
        text: t("只收集日记与 #task 笔记；知识笔记的检查清单不会进入待办。"),
      });
    }
    const list = card.createDiv({ cls: "sd-task-list" });
    list.createDiv({ cls: "sd-empty", text: t("加载中…") });

    // 渲染一条任务行到指定容器：库内待办用复选框直勾完成，Agent 任务用按钮。
    const renderTask = (container: HTMLElement, task: TaskItem): void => {
      const row = container.createDiv({
        cls: `sd-task-item ${task.depth > 0 ? "sd-task-child" : "sd-task-top"}`,
        attr: { "data-task-line": String(task.line) },
      });
      const main = row.createDiv({ cls: "sd-task-main" });

      if (task.path) {
        // 复选框：点一下直接完成，不弹确认（与日记里的复选框手感一致）。
        const checkbox = main.createEl("input", { type: "checkbox", cls: "sd-task-checkbox" });
        checkbox.setAttribute("aria-label", t("完成"));
        checkbox.onclick = () => {
          checkbox.disabled = true;
          checkbox.checked = true;
          // 就地标记完成：不整页重建，滚动位置、焦点、展开态都保留。
          row.addClass("is-done");
          const group = row.closest<HTMLElement>(".sd-task-group");
          const countEl = group?.querySelector<HTMLElement>(".sd-task-group-count");
          const countText = countEl?.textContent ?? "";
          const count = Number(countText.match(/\d+/)?.[0] ?? "0");
          countEl?.setText(countText.replace(String(count), String(Math.max(0, count - 1))));
          void this.plugin.tasks.complete(task.path, task.line, task.text).then((result) => {
            new Notice(t("待办已完成"));
            if (result.parentLines.length > 0) {
              // 所有自动勾选的祖先都就地同步，不整页重绘。
              const taskList = row.closest<HTMLElement>(".sd-task-list");
              for (const parentLine of result.parentLines) {
                const parentRow = taskList?.querySelector<HTMLElement>(
                  `[data-task-line="${parentLine}"]`
                );
                parentRow?.addClass("is-done");
                const parentBox = parentRow?.querySelector<HTMLInputElement>("input.sd-task-checkbox");
                if (parentBox) parentBox.checked = true;
                const parentCount = parentRow
                  ?.closest<HTMLElement>(".sd-task-group")
                  ?.querySelector<HTMLElement>(".sd-task-group-count");
                if (parentCount) {
                  const text = parentCount.textContent ?? "";
                  const value = Number(text.match(/\d+/)?.[0] ?? "0");
                  parentCount.setText(text.replace(String(value), String(Math.max(0, value - 1))));
                }
              }
              new Notice(t("子任务全部完成，父任务已自动完成"));
            }
          }).catch((error) => {
            checkbox.disabled = false;
            checkbox.checked = false;
            row.removeClass("is-done");
            if (countEl) countEl.setText(countText);
            new Notice(error instanceof Error ? error.message : t("操作失败"));
          });
        };
      }

      const button = main.createEl("button", {
        cls: "sd-task-open",
        text: task.text,
        attr: { title: task.path || t("Agent 任务") },
      });
      if (task.path) button.onclick = () => void this.plugin.app.workspace.openLinkText(task.path, "", false);
      else if (task.sourcePath) button.onclick = () => void this.openTaskSource(task.sourcePath, task.sourceLine);

      // 日期已在分组标题上；父项右侧只留行号，子项不再重复，Agent 任务保留来源说明。
      if (!task.path || task.depth === 0) {
        row.createDiv({
          cls: "sd-task-meta",
          text: task.path
            ? `L${task.line}`
            : task.sourcePath
              ? `Agent · ${t("原待办")} ${task.sourcePath.split("/").pop()}:${task.sourceLine ?? 1}`
              : `Agent · ${task.date}`,
        });
      }

      // Agent 任务没有 md 复选框，保留按钮操作。
      if (!task.path && task.memoId) {
        const memoId = task.memoId;
        const actions = row.createDiv({ cls: "sd-task-actions" });
        const claimBtn = actions.createEl("button", { text: t("认领") });
        claimBtn.onclick = () => {
          void this.plugin.agentApi.claimAgentTask(memoId, true).then(() => {
            new Notice(t("任务已认领"));
            // 就地标记已认领，不整页重建
            row.addClass("is-claimed");
            claimBtn.disabled = true;
          }).catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
        };
        const complete = actions.createEl("button", { text: t("完成") });
        complete.onclick = () => {
          complete.disabled = true;
          void confirmAction(this.app, t("确认完成此 Agent 待办？")).then((ok) => {
            if (!ok) {
              complete.disabled = false;
              return;
            }
            void this.plugin.agentApi.completeAgentTask(memoId, undefined, true).then(() => {
              new Notice(t("Agent 待办已完成"));
              row.addClass("is-done");
            }).catch((error) => {
              complete.disabled = false;
              new Notice(error instanceof Error ? error.message : t("操作失败"));
            });
          });
        };
      }
    };

    const load = agentOnly
      ? this.plugin.tasks.listGrouped().then(({ agent }) => filterAgentTasks(agent))
      : this.plugin.tasks.listGrouped().then(({ today, overdue, future, unscheduled, agent }) => [
          ...today,
          ...overdue,
          ...future,
          ...unscheduled,
          ...(enabled(this.plugin.store.settings, "agentTasks") ? agent : []),
        ]);
    void load.then((rawItems) => {
      // 渲染层再兜一次底：即使上游重复，也不在同一张卡片里画两行相同任务。
      const items = dedupeTasks(rawItems);
      list.empty();
      if (items.length === 0) {
        card.addClass("sd-card-empty");
        list.createDiv({ cls: "sd-empty", text: t("没有未完成待办。") });
        return;
      }
      // 按日期分组：一组一张卡片，组内保留缩进层级。
      const groups = new Map<string, TaskItem[]>();
      for (const task of items) {
        const key = task.path ? (task.undated ? t("未安排") : task.date) : t("Agent 任务");
        const group = groups.get(key) ?? [];
        group.push(task);
        groups.set(key, group);
      }
      const todayKey = dateKey(new Date());
      const tomorrowKey = dateKey(addDays(new Date(), 1));
      const unscheduledKey = t("未安排");
      const agentKey = t("Agent 任务");
      const rank = (key: string): number => {
        if (key === agentKey) return 4;
        if (key === unscheduledKey) return 3;
        if (key === todayKey) return 0;
        return key < todayKey ? 1 : 2;
      };
      // 组按「今天 → 逾期近→远 → 未来近→远 → 未安排 → Agent」固定排序，不依赖文件扫描顺序。
      const sorted = [...groups.entries()].sort(([a], [b]) => {
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff;
        return rank(a) === 1 ? b.localeCompare(a) : a.localeCompare(b);
      });
      const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const groupTitle = (key: string): string => {
        const weekday = weekdays[parseKey(key).getDay()] ?? "";
        const label = key === todayKey ? t("今天") : key === tomorrowKey ? t("明天") : key.slice(5);
        return `${label} · ${t(weekday)}`;
      };
      const limit = this.tasksExpanded ? items.length : 30;
      let rendered = 0;
      for (const [date, group] of sorted) {
        if (rendered >= limit) break;
        const visible = group.slice(0, Math.max(0, limit - rendered));
        const isDay = /^\d{4}-\d{2}-\d{2}$/.test(date);
        const section = list.createDiv({ cls: "sd-task-group" });
        if (date === todayKey) section.addClass("is-today");
        else if (isDay && date < todayKey) section.addClass("is-overdue");
        const head = section.createDiv({ cls: "sd-task-group-head" });
        const overdue = isDay && date < todayKey;
        const title = isDay ? groupTitle(date) : date;
        head.createSpan({ text: overdue ? `${title} · ${t("逾期")}` : title });
        head.createSpan({ cls: "sd-task-group-count", text: tf("{n} 项", { n: group.length }) });
        for (const task of visible) renderTask(section, task);
        rendered += visible.length;
      }
      if (items.length > 30) {
        const toggle = list.createEl("button", {
          cls: "sd-task-more",
          text: this.tasksExpanded ? t("收起待办") : tf("还有 {n} 条，展开全部", { n: items.length - 30 }),
        });
        toggle.onclick = () => {
          this.tasksExpanded = !this.tasksExpanded;
          this.render();
        };
      }
    }).catch((error) => {
      // 加载失败不能停在「加载中…」：清空列表并给出可见错误，刷新可重试。
      list.empty();
      card.addClass("sd-card-empty");
      list.createDiv({
        cls: "sd-empty",
        text: `${t("任务加载失败")}：${error instanceof Error ? error.message : String(error)}`,
      });
    });
  }

  async openTaskSource(path?: string, line?: number): Promise<void> {
    if (!path) return;
    await this.plugin.app.workspace.openLinkText(path, "", false);
    if (line) {
      const editor = this.plugin.app.workspace.activeEditor?.editor;
      editor?.setCursor({ line: Math.max(0, line - 1), ch: 0 });
    }
  }

  renderFooter(root: HTMLElement): HTMLElement {
    const footer = root.createDiv({ cls: "sd-footer" });
    footer.createSpan({ text: `Sediment ${this.plugin.manifest.version} · ${t("数据只留在本地")}` });
    const changelog = footer.createEl("button", { text: t("更新记录") });
    changelog.onclick = () => new ChangelogModal(this.plugin.app).open();
    if (enabled(this.plugin.store.settings, "decor") && this.plugin.store.settings.multiArtStyle) {
      const styleButton = footer.createEl("button", { text: t("换画风") });
      styleButton.onclick = (event) => this.showArtStyleMenu(event);
    }
    // 月报入口原在 insights section 内追加到页脚；页脚上移后按页签在此统一挂载。
    if (this.tab === "insights" && enabled(this.plugin.store.settings, "decor") && this.plugin.store.settings.showPoster) {
      footer.createEl("button", { text: t("月报") }).onclick = () => {
        new PosterModal(this.plugin.app, this.plugin.store, this.posterMonth).open();
      };
    }
    return footer;
  }

  analyticsCard(root: HTMLElement, title: string, subtitle = ""): HTMLElement {
    const card = root.createDiv({ cls: "sd-card" });
    const head = card.createDiv({ cls: "sd-card-head" });
    head.createDiv({ cls: "sd-card-title", text: title });
    if (subtitle) head.createDiv({ cls: "sd-card-sub", text: subtitle });
    return card;
  }

  bannerSvg(): string {
    const style = this.plugin.store.settings.artStyle;
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60;
    const daylight = hour >= 6 && hour < 18;
    const x = 180 + (hour / 24) * 1240;
    const y = Math.max(34, 60 - Math.sin(((hour - 6) / 12) * Math.PI) * 34);
    const celestial = daylight
      ? `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="34" fill="#ffe08a"/>`
      : `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="30" fill="#f2f0dc"/><text x="${x.toFixed(0)}" y="${(y + 10).toFixed(0)}" font-size="30" text-anchor="middle">${this.moonGlyph(now)}</text>`;
    if (style === "ink") {
      return `<svg viewBox="0 0 1600 300" preserveAspectRatio="xMidYMid slice" class="sd-banner-svg">
<rect width="1600" height="300" fill="#e9e7e1"/>
<path d="M0 150 q300 -90 560 10 q260 -120 520 -20 q260 -70 520 30 L1600 300 L0 300 Z" fill="#9aa0a3" opacity="0.5"/>
<path d="M0 210 q240 -70 480 10 q300 -90 560 -10 q260 -50 560 20 L1600 300 L0 300 Z" fill="#5f676c" opacity="0.6"/>
${celestial}
<rect x="1460" y="40" width="62" height="62" fill="#b6473f" opacity="0.85"/>
<text x="1491" y="82" font-size="30" text-anchor="middle" fill="#fff">沉</text></svg>`;
    }
    if (style === "city") {
      const buildings = Array.from({ length: 34 }, (_, index) => {
        const width = 28 + (index % 4) * 6;
        const height = 70 + ((index * 37) % 110);
        const bx = index * 48;
        const windows = Array.from({ length: 4 }, (_, row) =>
          Array.from({ length: 3 }, (_, col) =>
            `<rect x="${bx + 7 + col * 8}" y="${300 - height + 12 + row * 16}" width="4" height="6" fill="${(index + row + col) % 3 === 0 ? "#ffd987" : "#dbe6f0"}" opacity="0.7"/>`
          ).join("")
        ).join("");
        return `<rect x="${bx}" y="${300 - height}" width="${width}" height="${height}" fill="${daylight ? "#6d87a7" : "#2a3b57"}"/>${windows}`;
      }).join("");
      return `<svg viewBox="0 0 1600 300" preserveAspectRatio="xMidYMid slice" class="sd-banner-svg">
<rect width="1600" height="300" fill="${daylight ? "#d8b79b" : "#1b2740"}"/>${celestial}${buildings}</svg>`;
    }
    return `<svg viewBox="0 36 1600 300" preserveAspectRatio="xMinYMid slice" class="sd-banner-svg">
<defs>
  <linearGradient id="sd-lake-sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${daylight ? "#7fb0dc" : "#1c2b47"}"/>
    <stop offset="65%" stop-color="${daylight ? "#b4d6ee" : "#365078"}"/>
    <stop offset="100%" stop-color="${daylight ? "#e2f0f9" : "#6f8aa9"}"/>
  </linearGradient>
  <radialGradient id="sd-lake-glow"><stop offset="0%" stop-color="${daylight ? "#fff3c4" : "#eef2ff"}" stop-opacity="0.55"/><stop offset="100%" stop-color="${daylight ? "#fff3c4" : "#eef2ff"}" stop-opacity="0"/></radialGradient>
  <linearGradient id="sd-lake-water" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${daylight ? "#8dbadd" : "#2d4163"}"/>
    <stop offset="100%" stop-color="${daylight ? "#cfe4f2" : "#4a6384"}"/>
  </linearGradient>
</defs>
<rect width="1600" height="300" fill="url(#sd-lake-sky)"/>
<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="150" fill="url(#sd-lake-glow)"/>
${celestial}
<path d="M120 76 q70 -30 140 -2 q45 -20 96 4" stroke="#ffffff" stroke-width="14" fill="none" opacity="0.16" stroke-linecap="round"/>
<path d="M720 120 q80 -26 160 0 q50 -18 100 4" stroke="#ffffff" stroke-width="10" fill="none" opacity="0.12" stroke-linecap="round"/>
<path d="M0 218 L120 168 L210 200 L330 132 L450 200 L560 158 L690 214 L820 170 L960 218 L1090 166 L1220 210 L1360 158 L1500 204 L1600 176 L1600 250 L0 250 Z" fill="#6f9dc6" opacity="0.28"/>
<path d="M0 238 L120 184 L210 214 L330 146 L450 214 L560 172 L690 228 L820 184 L960 232 L1090 180 L1220 224 L1360 172 L1500 218 L1600 190 L1600 264 L0 264 Z" fill="#3f6f9f" opacity="0.5"/>
<rect y="244" width="1600" height="16" fill="${daylight ? "#e2f0f9" : "#8ba4bf"}" opacity="0.18"/>
<rect x="138" y="152" width="20" height="86" fill="#f5f5f2"/>
<path d="M138 168 h20 M138 198 h20" stroke="#d9544d" stroke-width="8"/>
<path d="M136 152 h24 l-6 -14 h-12 Z" fill="#d9544d"/>
<rect x="143" y="134" width="10" height="8" fill="#ffe9a8"/>
<rect y="258" width="1600" height="78" fill="url(#sd-lake-water)" opacity="0.85"/>
<ellipse cx="${x.toFixed(0)}" cy="276" rx="46" ry="8" fill="${daylight ? "#fff3c4" : "#eef2ff"}" opacity="0.2"/></svg>`;
  }

  updateBanner(): void {
    if (this.bannerEl) setSvg(this.bannerEl, this.bannerSvg());
  }

  /** 活跃徽章与 24h/7d 计数随时间变化：只重绘状态卡，不整页刷新。 */
  refreshAgentStatusCard(): void {
    const card = this.contentEl.querySelector<HTMLElement>(".sd-agent-status-card");
    if (card) paintAgentStatus(this, card);
  }

  updatePomodoroButton(): void {
    const button = this.contentEl.querySelector<HTMLButtonElement>(".sd-pomodoro-button");
    if (!button) return;
    const state = this.plugin.pomodoro.state();
    if (state.disabled) {
      button.textContent = t("接管专注计时");
      return;
    }
    const minutes = String(Math.floor(state.remaining / 60)).padStart(2, "0");
    const seconds = String(state.remaining % 60).padStart(2, "0");
    const mode = state.mode === "focus" ? t("专注") : state.mode === "short" ? t("短休") : t("长休");
    // 空闲时给出明确动作文案；运行时显示倒计时。
    button.textContent = state.running
      ? `⏸ ${mode} ${minutes}:${seconds}`
      : t("开始专注（记入统计）");
  }

  /** 画风直选菜单：一步选中目标画风，替代旧的循环切换。 */
  showArtStyleMenu(event: MouseEvent): void {
    buildArtStyleMenu(this.plugin, () => this.render()).showAtMouseEvent(event);
  }
}
