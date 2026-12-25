import { enabled } from "../modules";
import { App, Notice, PluginSettingTab, Setting, type SettingDefinitionItem } from "obsidian";
import {
  migrateLegacyFolders,
  planFolderMigrations,
  undoFolderMigration,
  type FolderMigrationOutcome,
} from "../features/folder-migration";
import {
  createDailyNotesAccess,
  syncDailyNotesFolder,
} from "../features/daily-notes-sync";
import { confirmAction } from "./confirm-modal";
import type { SedimentPlugin } from "../main";
import { METRICS, type DiagnosticRecord, type MetricKey, type SedimentSettings } from "../types";
import { resolveLocale, setLocale, t, tf } from "../i18n";
import { SETTINGS_GROUPS, settingsSection, SIMPLE_SECTION_IDS } from "./settings-sections";
import type { SettingsSectionContext } from "./settings-context";
import { parseDailyNoteFormat, validateFolderInput } from "./settings-pure";
import { renderModules } from "./modules-panel";
import { renderAgentSections } from "./settings-agent";
import { renderBackupSection, renderDataCorruptionCard } from "./settings-backup";
import { renderStatsSection } from "./settings-stats";
import { renderSearchSection } from "./settings-search";
import { renderConnectionSection } from "./settings-connection";
import { renderClientsSection } from "./settings-clients";
import { DiagnosticsModal } from "./diagnostics-modal";
import { shouldShowSettingsOnboarding } from "../views/dashboard/onboarding";

/** 引导区渲染依赖：显式传参而非依赖设置页实例，便于单测用假容器验证两个开关互不连带。 */
export interface OnboardingCardsDeps {
  containerEl: HTMLElement;
  settings: SedimentSettings;
  save: () => void;
  /** 看板引导开关变化后重绘看板，让改动立即可见。 */
  refreshViews: () => void;
  rerender: () => void;
}

/**
 * 设置页引导区：看板引导与设置页引导是两个独立开关，各自可关闭、可恢复。
 * 以前两张卡共用 onboardingDismissed，关掉一张会连带另一张——拆开后各自只读写自己的字段。
 */
export function renderOnboardingCards(deps: OnboardingCardsDeps): void {
  const { containerEl, settings, save } = deps;
  const onboarding = containerEl.createDiv({ cls: "sd-onboarding" });
  if (!shouldShowSettingsOnboarding(settings.settingsOnboardingDismissed)) {
    onboarding.addClass("is-dismissed");
    const restore = onboarding.createDiv({ cls: "sd-onboarding-restore" });
    restore.createSpan({ text: t("设置页引导已关闭，可在需要时重新显示。") });
    restore.createEl("button", { text: t("重新显示设置页引导") }).onclick = () => {
      settings.settingsOnboardingDismissed = false;
      save();
      deps.rerender();
    };
  } else {
    const head = onboarding.createDiv({ cls: "sd-onboarding-head" });
    head.createDiv({ cls: "sd-card-title", text: t("首次使用检查") });
    head.createEl("button", {
      cls: "sd-onboarding-close",
      text: t("关闭引导"),
      attr: { "aria-label": t("关闭引导") },
    }).onclick = () => {
      settings.settingsOnboardingDismissed = true;
      save();
      deps.rerender();
    };
    onboarding.createDiv({
      cls: "sd-card-sub",
      text: t("先确认日记目录、数据位置和备份；Agent 接入是可选的。"),
    });
    // 待审机制是 confirm 档的核心约束：引导里必须讲清「先挂起、采纳才落盘、可回退」。
    onboarding.createDiv({
      cls: "sd-card-sub",
      text: t("待审机制：在「确认后写入」档，Agent 的写操作不会直接落盘，而是先挂起为待审项；你在看板「待审写入」中采纳后才写入笔记，驳回则不写入（仍会记录驳回决定）。修改已有笔记时可从变更历史回退；新建写入没有旧版本可回退。"),
    });
  }

  // 看板引导单独一行：只读写 onboardingDismissed，与设置页引导互不影响。
  const dashboard = containerEl.createDiv({ cls: "sd-onboarding-restore" });
  if (settings.onboardingDismissed) {
    dashboard.createSpan({ text: t("看板引导已关闭，可在需要时重新显示。") });
    dashboard.createEl("button", { text: t("重新显示看板引导") }).onclick = () => {
      settings.onboardingDismissed = false;
      save();
      deps.refreshViews();
      deps.rerender();
    };
  } else {
    dashboard.createSpan({ text: t("看板引导：空库时会在看板顶部显示上手步骤。") });
    dashboard.createEl("button", { text: t("关闭看板引导") }).onclick = () => {
      settings.onboardingDismissed = true;
      save();
      deps.refreshViews();
      deps.rerender();
    };
  }
}

/** 诊断日志入口的渲染依赖：createSetting 可注入，便于单测断言开关绑定的设置项。 */
export interface DiagnosticsSettingsDeps {
  containerEl: HTMLElement;
  settings: SedimentSettings;
  save: () => void;
  app: App;
  records: DiagnosticRecord[];
  createSetting?: (el: HTMLElement) => Setting;
}

/**
 * 诊断日志入口：以前只有命令面板能打开弹窗，开关也没有任何界面。
 * 开关只决定「之后是否继续记录」，查看按钮始终可用——关闭记录不等于丢弃已有日志。
 */
export function renderDiagnosticsSettings(deps: DiagnosticsSettingsDeps): void {
  const create = deps.createSetting ?? ((el: HTMLElement) => new Setting(el));
  create(deps.containerEl)
    .setName(t("记录诊断日志"))
    .setDesc(t("关闭后不再新增诊断事件；已记录的日志仍可随时查看。"))
    .addToggle((toggle) =>
      toggle.setValue(deps.settings.diagnosticsEnabled).onChange((value) => {
        deps.settings.diagnosticsEnabled = value;
        deps.save();
      })
    );
  create(deps.containerEl)
    .setName(t("查看诊断日志"))
    .setDesc(t("查看数据迁移、Agent 权限拒绝、慢查询与存储异常的记录；不含令牌或笔记正文。"))
    .addButton((button) =>
      button.setButtonText(t("查看诊断日志")).onClick(() => {
        new DiagnosticsModal(deps.app, deps.records).open();
      })
    );
}

export class SedimentSettingTab extends PluginSettingTab {
  /** 统计权重/封顶输入的防抖定时器：设置页隐藏时统一清理，避免离开后仍触发重算与落盘。 */
  private weightTimers = new Set<number>();
  /** 设置搜索关键词：跨重渲染保留，便于连续调整同一组设置。 */
  private settingsQuery = "";

  constructor(app: App, private plugin: SedimentPlugin) {
    super(app, plugin);
  }

  hide(): void {
    for (const id of this.weightTimers) window.clearTimeout(id);
    this.weightTimers.clear();
    super.hide();
  }

  /**
   * 1.13+ 的声明式设置 API 与现有 800 行命令式设置页二选一：返回非空会完全取代 display()，
   * 为了同时兼容 1.8.7+ 与自定义分区/隐藏逻辑，这里保留命令式渲染，声明式清单留空。
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [];
  }

  display(): void {
    this.renderSettings();
  }

  /**
   * 实际渲染入口。Obsidian 在 1.13+ 弃用 display()，但声明式设置 API 需要
   * 整体重写 800 行设置页；这里把刷新调用收敛到私有方法，兼容旧版的同时
   * 避免在类内反复触发弃用提示。
   */
  private renderSettings(): void {
    const { containerEl } = this;
    // 局部刷新（语言、令牌、安装规则）后保持在原位置，避免每次都被弹回顶部。
    const scrollTop = containerEl.scrollTop;
    containerEl.empty();
    new Setting(containerEl).setName(t("Sediment 设置")).setHeading();
    const settings = this.plugin.store.settings;
    const save = () => void this.plugin.saveSettings();

    // 损坏出口必须在最前面：写入已暂停时，用户第一眼就要看到「重置为新库 / 从备份恢复」。
    renderDataCorruptionCard(this.settingsContext(containerEl, settings, save));

    // 上手引导可关闭：关闭状态持久化，并留一行重新显示入口，避免误关后找不回来。
    const modules = containerEl.createEl("details", { cls: "sd-settings-modules" });
    modules.createEl("summary", { text: t("扩展模块") });
    renderModules(modules, this.plugin, () => { this.renderSettings(); const panel = containerEl.querySelector<HTMLDetailsElement>(".sd-settings-modules"); if (panel) panel.open = true; });
    if (settings.profile !== "simple") renderOnboardingCards({
      containerEl,
      settings,
      save,
      refreshViews: () => this.plugin.refreshViews(),
      rerender: () => this.renderSettings(),
    });

    // 搜索过滤：全部模式约 40+ 项，输入关键词即时隐藏不匹配项，不重建页面。
    const search = new Setting(containerEl)
      .setName(t("搜索设置"))
      .setDesc(t("按名称或说明过滤，输入即生效。"))
      .addText((text) =>
        text
          .setPlaceholder(t("例如：端口、备份、权重"))
          .setValue(this.settingsQuery)
          .onChange((value) => {
            this.settingsQuery = value;
            this.applySettingsFilter(containerEl);
          })
      );
    search.settingEl.addClass("sd-settings-search");

    // 详略切换：simple 只显示审计核心；all 显示全部。字段保留，设置不丢。
    const simple = settings.settingsDetail !== "all";
    containerEl.addClass("sd-settings-container");
    containerEl.toggleClass("is-simple", simple);
    new Setting(containerEl)
      .setName(t("设置详略"))
      .setDesc(t("简洁模式只显示审计核心设置；其余外观与实验、统计权重与检索增强在「全部」中。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("simple", t("简洁（推荐）"))
          .addOption("all", t("全部设置"))
          .setValue(simple ? "simple" : "all")
          .onChange((value) => {
            settings.settingsDetail = value as "simple" | "all";
            save();
            // 只切换容器类，靠 CSS 收起/展开分区；不重建页面，滚动位置与焦点都保留。
            containerEl.toggleClass("is-simple", value !== "all");
          })
      );

    // 分区 IA 的单一事实源在 settings-sections.ts；这里按声明顺序渲染标题与内容。
    // 简洁模式下非核心分区只隐藏不卸载，切换「全部」时无需重建整页。
    const links = containerEl.createDiv({ cls: "sd-section-links" });
    for (const [label, ids] of SETTINGS_GROUPS) {
      const title = t(label);
      const sections = ids.map(settingsSection)
        .filter(section => (section.id !== "stats" || enabled(settings, "stats")) &&
          (section.id !== "search" || enabled(settings, "semantic")));
      if (!sections.length) continue;
      const simpleGroup = sections.some(section => SIMPLE_SECTION_IDS.has(section.id));
      const group = containerEl.createEl("section", { cls: "sd-settings-group", attr: { "aria-label": title } });
      group.toggleClass("is-simple", simpleGroup);
      group.tabIndex = -1;
      const link = links.createEl("button", { text: title });
      link.toggleClass("is-simple", simpleGroup);
      link.onclick = () => {
        group.focus({ preventScroll: true });
        group.scrollIntoView({ block: "start" });
      };
      for (const section of sections) {
        const sectionEl = group.createDiv({
          cls: "sd-settings-section" + (SIMPLE_SECTION_IDS.has(section.id) ? " is-simple" : ""),
        });
        sectionEl.setAttribute("data-section", section.id);
        new Setting(sectionEl).setName(t(section.title)).setHeading();
        if (section.id === "basics") this.renderBasics(sectionEl, settings, save);
        else if (section.id === "appearance") this.renderAppearanceSettings(sectionEl, settings, save);
        else if (section.id === "agent") renderAgentSections(this.settingsContext(sectionEl, settings, save));
        else if (section.id === "backup") renderBackupSection(this.settingsContext(sectionEl, settings, save));
        else if (section.id === "stats") renderStatsSection(this.settingsContext(sectionEl, settings, save));
        else if (section.id === "search") renderSearchSection(this.settingsContext(sectionEl, settings, save));
        else if (section.id === "connection") renderConnectionSection(this.settingsContext(sectionEl, settings, save));
        else renderClientsSection(this.settingsContext(sectionEl, settings, save));
      }
    }

    this.applySettingsFilter(containerEl);
    if (scrollTop > 0) containerEl.scrollTop = scrollTop;
  }

  /** 按关键词过滤设置项：匹配名称与说明；搜索时临时展开所有分区，零命中分区整块隐藏。 */
  private applySettingsFilter(containerEl: HTMLElement): void {
    const query = this.settingsQuery.trim().toLowerCase();
    const searching = query.length > 0;
    containerEl.toggleClass("is-searching", searching);
    for (const el of Array.from(containerEl.querySelectorAll<HTMLElement>(".setting-item"))) {
      if (el.classList.contains("sd-settings-search") || el.classList.contains("setting-item-heading")) continue;
      if (!searching) {
        el.removeClass("sd-hidden-setting");
        continue;
      }
      const text = el.textContent?.toLowerCase() ?? "";
      el.toggleClass("sd-hidden-setting", !text.includes(query));
    }
    let matchedSections = 0;
    for (const section of Array.from(containerEl.querySelectorAll<HTMLElement>(".sd-settings-section"))) {
      if (!searching) {
        section.removeClass("sd-hidden-section");
        continue;
      }
      const visible = Array.from(section.querySelectorAll<HTMLElement>(".setting-item")).some(
        (el) => !el.classList.contains("sd-hidden-setting") && !el.classList.contains("setting-item-heading")
      );
      section.toggleClass("sd-hidden-section", !visible);
      if (visible) matchedSections += 1;
    }
    // 直接同步分组可见性，避免 CSS 关系选择器在整个设置树上反复失效。
    for (const group of Array.from(containerEl.querySelectorAll<HTMLElement>(".sd-settings-group"))) {
      const visible = Array.from(group.querySelectorAll<HTMLElement>(".sd-settings-section")).some(
        (section) => !section.classList.contains("sd-hidden-section")
      );
      group.toggleClass("sd-hidden-group", !visible);
    }
    let empty = containerEl.querySelector<HTMLElement>(".sd-settings-empty");
    if (!empty) {
      empty = containerEl.createDiv({ cls: "sd-settings-empty", text: t("没有匹配的设置项，换个关键词试试。") });
    }
    containerEl.toggleClass("has-no-match", searching && matchedSections === 0);
  }

  /** 分区模块的公共上下文：显式传参替代原先的 this 依赖。 */
  private settingsContext(
    containerEl: HTMLElement,
    settings: SedimentSettings,
    save: () => void
  ): SettingsSectionContext {
    return {
      app: this.app,
      plugin: this.plugin,
      containerEl,
      settings,
      save,
      rerender: () => this.renderSettings(),
      weightTimers: this.weightTimers,
    };
  }

  private renderBasics(containerEl: HTMLElement, settings: SedimentSettings, save: () => void): void {
    new Setting(containerEl)
      .setName(t("界面语言"))
      .setDesc(t("跟随 Obsidian（auto），或强制中文 / 英文。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("auto", t("跟随系统"))
          .addOption("zh", t("中文"))
          .addOption("en", t("英文"))
          .setValue(settings.language)
          .onChange((value) => {
            settings.language = value as "auto" | "zh" | "en";
            setLocale(resolveLocale(settings.language));
            save();
            this.plugin.refreshViews();
            this.renderSettings();
          })
      );

    if (enabled(settings, "memo") || enabled(settings, "tasks")) new Setting(containerEl)
      .setName(t("日记文件夹"))
      .setDesc(t("速记写入的目录，留空表示库根目录。"))
      .addText((text) =>
        text
          .setPlaceholder("Sediment/daily")
          .setValue(settings.dailyNoteFolder)
          .onChange((value) => {
            const result = validateFolderInput(value, false);
            if (!result.ok) {
              new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
              text.setValue(settings.dailyNoteFolder);
              return;
            }
            settings.dailyNoteFolder = result.value;
            save();
          })
      );

    if (enabled(settings, "memo") || enabled(settings, "tasks")) new Setting(containerEl)
      .setName(t("日记文件名格式"))
      .setDesc(t("支持 YYYY / MM / DD 占位符。"))
      .addText((text) =>
        text
          .setPlaceholder("YYYY-MM-DD")
          .setValue(settings.dailyNoteFormat)
          .onChange((value) => {
            const { format, unsupported } = parseDailyNoteFormat(value);
            if (unsupported.length > 0) {
              new Notice(tf("不支持的日期占位符：{tokens}", { tokens: unsupported.join(", ") }));
              return;
            }
            settings.dailyNoteFormat = format;
            save();
          })
      );

    if (enabled(settings, "memo")) new Setting(containerEl)
      .setName(t("速记段落标题"))
      .addText((text) =>
        text
          .setPlaceholder(t("例如：## 速记"))
          .setValue(settings.memoHeading)
          .onChange((value) => {
            settings.memoHeading = value || "## 速记";
            save();
          })
      );

    if (enabled(settings, "stats") || enabled(settings, "logs")) new Setting(containerEl)
      .setName(t("每周起始日"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("1", t("周一"))
          .addOption("0", t("周日"))
          .setValue(String(settings.weekStart))
          .onChange((value) => {
            settings.weekStart = value === "0" ? 0 : 1;
            save();
            this.plugin.refreshViews();
          })
      );

    if (enabled(settings, "stats")) new Setting(containerEl)
      .setName(t("热力图默认指标"))
      .addDropdown((dropdown) => {
        for (const metric of METRICS) dropdown.addOption(metric.key, t(metric.label));
        dropdown.setValue(settings.heatmapMetric).onChange((value) => {
          settings.heatmapMetric = value as MetricKey;
          save();
          this.plugin.refreshViews();
        });
      });

    if (enabled(settings, "stats")) new Setting(containerEl)
      .setName(t("统计有效编辑会话"))
      .setDesc(t("同一文件同一天最多记一次，避免连续键入刷分。"))
      .addToggle((toggle) =>
        toggle.setValue(settings.trackEdits).onChange((value) => {
          settings.trackEdits = value;
          save();
        })
      );

    if (enabled(settings, "logs")) new Setting(containerEl)
      .setName(t("复盘归档文件夹"))
      .addText((text) =>
        text
          .setPlaceholder("Sediment/reviews")
          .setValue(settings.reviewFolder)
          .onChange((value) => {
            const result = validateFolderInput(value, false);
            if (!result.ok) {
              new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
              text.setValue(settings.reviewFolder);
              return;
            }
            settings.reviewFolder = result.value;
            save();
          })
      );

    // 旧默认目录迁移：数据位置维护，留在基础区，简洁模式下也能找到。
    const migrationSetting = new Setting(containerEl)
      .setName(t("旧版目录迁移"))
      .setDesc(
        t("把旧默认目录（daily、reviews、agent-logs、knowledge、sediment-backup）整体移入 Sediment/，避免与库内已有目录撞名。仅迁移仍是旧默认值的目录，自定义路径不受影响。")
      )
      .addButton((button) =>
        button.setButtonText(t("一键迁移")).onClick(() => void this.runLegacyFolderMigration())
      );
    if (this.plugin.store.data.folderMigration) {
      migrationSetting.addButton((button) =>
        button
          .setButtonText(t("撤销迁移"))
          .setCta()
          .onClick(() => void this.undoLegacyFolderMigration())
      );
    }

    // 诊断日志：开关与查看入口都放在基础区，简洁模式下也找得到（命令面板之外唯一的界面入口）。
    renderDiagnosticsSettings({
      containerEl,
      settings,
      save,
      app: this.app,
      records: this.plugin.store.data.diagnostics ?? [],
    });
  }

  /** 外观、写作偏好与实验性开关：不属于审计核心，简洁模式下整区收起。 */
  private renderAppearanceSettings(containerEl: HTMLElement, settings: SedimentSettings, save: () => void): void {
    if (enabled(settings, "stats")) new Setting(containerEl)
      .setName(t("每日写作目标"))
      .setDesc(t("看板今天卡片显示进度，0 表示关闭。"))
      .addText((text) =>
        text
          .setPlaceholder("1000")
          .setValue(String(settings.dailyWordGoal))
          .onChange((value) => {
            const goal = Number(value);
            settings.dailyWordGoal = Number.isFinite(goal) && goal >= 0 ? goal : 1000;
            save();
            this.plugin.refreshViews();
          })
      );

    new Setting(containerEl)
      .setName(t("界面密度"))
      .setDesc(t("精简模式优先显示捕获、任务和摘要。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("compact", t("精简"))
          .addOption("standard", t("标准"))
          .addOption("full", t("完整"))
          .setValue(settings.layoutDensity)
          .onChange((value) => {
            settings.layoutDensity = value as "compact" | "standard" | "full";
            save();
            this.plugin.refreshViews();
          })
      );

    if (enabled(settings, "focus")) new Setting(containerEl)
      .setName(t("启用专注时长采集"))
      .setDesc(t("在「知识地层」显示专注按钮；完成后计入当日专注分钟与地层专注层。关闭后专注层为 0。"))
      .addToggle((toggle) =>
        toggle.setValue(settings.focusTrackingEnabled).onChange((value) => {
          settings.focusTrackingEnabled = value;
          save();
          this.plugin.refreshViews();
        })
      );

    new Setting(containerEl)
      .setName(t("减少动态效果"))
      .setDesc(t("关闭横幅和卡片动画，保留必要状态反馈。"))
      .addToggle((toggle) =>
        toggle.setValue(settings.reducedMotion).onChange((value) => {
          settings.reducedMotion = value;
          save();
          this.plugin.refreshViews();
        })
      );

    if (!enabled(settings, "decor") && !enabled(settings, "memo")) return;
    new Setting(containerEl).setName(t("实验性功能")).setHeading();
    const experimental: Array<[keyof SedimentSettings, string, string]> = [
      ["showMoonPhase", t("月相日历"), t("年度画像中显示月相页签（装饰性，默认关闭）。")],
      ["showMemoWander", t("速记漫步"), t("按共同词推荐一条旧速记（默认关闭）。")],
      ["showPoster", t("月报海报导出"), t("洞察页脚显示月报 PNG 导出（默认关闭）。")],
      ["multiArtStyle", t("多画风切换"), t("开放像素湖面 / 水墨 / 城市三种画风切换（默认关闭，固定湖面）。")],
    ];
    for (const [key, name, desc] of experimental) {
      if (!enabled(settings, key === "showMemoWander" ? "memo" : "decor")) continue;
      if (key === "showMoonPhase" && !enabled(settings, "yearly")) continue;
      if (key === "showPoster" && !enabled(settings, "insights")) continue;
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) =>
          toggle.setValue(Boolean(settings[key])).onChange((value) => {
            (settings[key] as boolean) = value;
            save();
            this.plugin.refreshViews();
          })
        );
    }

    if (enabled(settings, "decor") && settings.multiArtStyle) new Setting(containerEl)
      .setName(t("看板画风"))
      .setDesc(t("像素湖面 / 水墨山水 / 像素城市，也可在看板页脚点「换画风」。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("lake", t("像素湖面"))
          .addOption("ink", t("水墨山水"))
          .addOption("city", t("像素城市"))
          .setValue(settings.artStyle)
          .onChange((value) => {
            settings.artStyle = value as "lake" | "ink" | "city";
            save();
            this.plugin.refreshViews();
          })
      );
  }


  /** 一键把旧默认目录收进 Sediment/：确认 → 逐文件移动（保留链接）→ 同步日记插件 → 记录 → 保存。 */
  private async runLegacyFolderMigration(): Promise<void> {
    const settings = this.plugin.store.settings;
    const plan = planFolderMigrations(settings);
    if (plan.length === 0) {
      new Notice(t("没有需要迁移的旧默认目录。"));
      return;
    }
    const list = plan.map((item) => `  ${item.from} → ${item.to}`).join("\n");
    const confirmed = await confirmAction(
      this.app,
      tf(
        "将迁移以下旧默认目录到 Sediment/：\n{list}\n\n文件会逐个移动（Obsidian 内的链接自动更新）；目标已有同名文件的目录会整体跳过。若 Obsidian 核心「日记」插件指向旧目录，将自动同步到新目录；无法自动同步时会提示手动修改。确定继续？",
        { list }
      )
    );
    if (!confirmed) return;

    let outcome: FolderMigrationOutcome;
    try {
      outcome = await migrateLegacyFolders({
        settings,
        vault: this.app.vault,
        fileManager: this.app.fileManager,
      });
    } catch (error) {
      new Notice(
        tf("目录迁移失败：{error}", { error: error instanceof Error ? error.message : String(error) }),
        10_000
      );
      return;
    }

    const parts: string[] = [];
    if (outcome.migrated.length > 0) {
      this.plugin.store.logDiagnostic(
        "storage",
        tf("目录迁移完成：{n} 个目录、{files} 个文件", { n: outcome.migrated.length, files: outcome.movedFiles })
      );
      parts.push(tf("已迁移 {n} 个目录、{files} 个文件", { n: outcome.migrated.length, files: outcome.movedFiles }));

      // 若 daily 目录确实迁移了，尝试自动同步核心日记插件路径。
      let dailyNotesBefore: string | undefined;
      const dailyItem = outcome.migrated.find((item) => item.key === "dailyNoteFolder");
      if (dailyItem) {
        const access = createDailyNotesAccess(this.app);
        // 仅在插件当前仍指向旧目录时才会改写，记录改写前的旧值用于撤销。
        const current = access?.get() ?? null;
        const sync = syncDailyNotesFolder(access, dailyItem.from, dailyItem.to);
        if (sync === "changed") {
          dailyNotesBefore = current ?? dailyItem.from;
          parts.push(t("已自动同步核心「日记」插件目录"));
        } else if (sync === "unavailable") {
          parts.push(t("无法自动同步核心「日记」插件目录，请手动修改其设置"));
        }
      }

      this.plugin.store.data.folderMigration = {
        at: new Date().toISOString(),
        items: outcome.migrated.map((item) => ({ key: item.key, from: item.from, to: item.to })),
        ...(dailyNotesBefore !== undefined ? { dailyNotesFolderBefore: dailyNotesBefore } : {}),
      };
      await this.plugin.saveSettings();
      this.plugin.semantic.invalidate();
      this.plugin.refreshViews();
    }
    for (const item of outcome.skipped) {
      parts.push(tf("已跳过 {from}（{reason}）", { from: item.from, reason: item.reason }));
    }
    for (const item of outcome.failed) {
      parts.push(tf("失败 {from}（{reason}）", { from: item.from, reason: item.reason }));
    }
    new Notice(parts.join("；"), outcome.failed.length > 0 ? 15_000 : 6_000);
    if (outcome.migrated.length > 0) this.renderSettings();
  }

  /** 撤销上一次目录迁移：确认 → 反向搬回 → 还原日记插件 → 清记录。 */
  private async undoLegacyFolderMigration(): Promise<void> {
    const record = this.plugin.store.data.folderMigration;
    if (!record) {
      new Notice(t("没有可撤销的目录迁移。"));
      return;
    }
    const confirmed = await confirmAction(
      this.app,
      t("撤销迁移会把目录从 Sediment/ 搬回旧位置并还原设置，确定继续？")
    );
    if (!confirmed) return;

    let outcome: FolderMigrationOutcome;
    try {
      outcome = await undoFolderMigration(
        {
          settings: this.plugin.store.settings,
          vault: this.app.vault,
          fileManager: this.app.fileManager,
        },
        record
      );
    } catch (error) {
      new Notice(
        tf("撤销迁移失败：{error}", { error: error instanceof Error ? error.message : String(error) }),
        10_000
      );
      return;
    }

    const parts: string[] = [];
    if (outcome.migrated.length > 0) {
      parts.push(tf("已撤销 {n} 个目录、{files} 个文件", { n: outcome.migrated.length, files: outcome.movedFiles }));
      // 还原日记插件：仅当它仍指向我们改写后的新目录时回退。
      if (record.dailyNotesFolderBefore !== undefined) {
        const dailyItem = record.items.find((item) => item.key === "dailyNoteFolder");
        if (dailyItem) {
          const access = createDailyNotesAccess(this.app);
          const sync = syncDailyNotesFolder(access, dailyItem.to, record.dailyNotesFolderBefore);
          if (sync === "changed") parts.push(t("已还原核心「日记」插件目录"));
          else if (sync === "unavailable") parts.push(t("核心「日记」插件目录需手动还原"));
        }
      }
    }
    for (const item of outcome.skipped) {
      parts.push(tf("已跳过 {from}（{reason}）", { from: item.from, reason: item.reason }));
    }
    for (const item of outcome.failed) {
      parts.push(tf("失败 {from}（{reason}）", { from: item.from, reason: item.reason }));
    }

    // 全部撤销成功（无失败、无跳过）才清空记录；部分失败时保留以便重试。
    if (outcome.failed.length === 0 && outcome.skipped.length === 0) {
      this.plugin.store.data.folderMigration = null;
    }
    await this.plugin.saveSettings();
    this.plugin.semantic.invalidate();
    this.plugin.refreshViews();
    new Notice(parts.join("；") || t("没有需要撤销的目录。"), outcome.failed.length > 0 ? 15_000 : 6_000);
    this.renderSettings();
  }
}
