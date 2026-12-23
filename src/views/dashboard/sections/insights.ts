import { enabled } from "../../../modules";
/** 知识地层页签的渲染逻辑。所有共享状态/方法通过 view 访问。 */
import { MarkdownRenderer, Notice } from "obsidian";
import { buildWeeklyReview } from "../../../features/review";
import { parseKey } from "../../../utils/dates";
import {
  barChart as barChartSvg,
  mean,
  multiLine as multiLineSvg,
  type ChartRef,
} from "../../../utils/charts";
import { t, tf } from "../../../i18n";
import { narrowedChartDays } from "../../../utils/overview-stats";
import { appendSvg } from "../../../utils/dom";
import { RANGE_OPTIONS } from "../constants";
import type { DashboardView } from "../../dashboard-view";
import { renderChartLegend, renderHeatmap, renderStrata } from "./insights-charts";
import { renderInsightsSummary, renderKnowledgeState, renderOverview } from "./insights-summary";
import { renderYearly } from "./insights-yearly";

export { renderYearly };
// 兼容旧的桶导入路径：这些函数已迁到子模块，仍从本文件透传。
export { renderHeatmap, renderStrata } from "./insights-charts";
export { renderInsightsSummary, renderKnowledgeState, renderOverview } from "./insights-summary";

export function renderInsights(view: DashboardView, root: HTMLElement): void {
  const body = root.createDiv({ cls: "sd-body" });
  const subnav = body.createDiv({ cls: "sd-subnav" });
  const sections: Array<[typeof view.insightsSection, string]> = [
    ["strata", t("地层剖面")],
    ["trend", t("写作趋势")],
    ["folders", t("投入分布")],
    ["wheel", t("年轮")],
    ["fingerprint", t("知识指纹")],
    ...(view.plugin.store.settings.showMoonPhase ? [["moon", t("月相")] as [typeof view.insightsSection, string]] : []),
    ["review", t("本周复盘")],
  ];
  const s = view.plugin.store.settings;
  const visible = sections.filter(([key]) => {
    if (key === "review") return enabled(s, "logs");
    if (key === "moon") return enabled(s, "decor") && enabled(s, "yearly");
    return (key !== "wheel" && key !== "fingerprint") || enabled(s, "yearly");
  });
  if (!visible.some(([key]) => key === view.insightsSection)) view.insightsSection = "strata";
  for (const [key, label] of visible) {
    // 所有入口都保留：窄屏由 CSS 横向滚动承载，不静默阉割功能。
    const button = subnav.createEl("button", {
      cls: key === view.insightsSection ? "is-active" : "",
      text: label, attr: { "aria-pressed": String(key === view.insightsSection) },
    });
    button.onclick = () => {
      view.insightsSection = key;
      view.render();
    };
  }

  const content = body.createDiv({ cls: "sd-insight-content" });
  if (view.insightsSection === "strata") {
    renderKnowledgeState(view, content);
    const history = content.createDiv({ cls: "sd-activity-history" });
    renderInsightsSummary(view, history);
    renderStrata(view, history);
    // 热力图降为附属：默认折叠，展开后仍是完整的 WAI-ARIA grid。
    const folded = content.createEl("details", { cls: "sd-strata-heatmap" });
    folded.open = view.strataHeatmapOpen;
    folded.ontoggle = () => {
      view.strataHeatmapOpen = folded.open;
    };
    folded.createEl("summary", { text: t("年度活跃热力图（附属）") });
    renderHeatmap(view, folded);

    if (view.insightsExpanded) renderOverview(view, content);
  } else if (view.insightsSection === "trend") {
    renderAnalytics(view, content, "trend");
  } else if (view.insightsSection === "folders") {
    renderAnalytics(view, content, "folders");
    renderAnalytics(view, content, "rhythm");
  } else if (view.insightsSection === "wheel" || view.insightsSection === "fingerprint" || view.insightsSection === "moon") {
    renderYearly(view, content);
  } else {
    renderReview(view, content);
  }
}


// 用 store.getDay 的返回结构作为 days 元素类型，避免与具体 Record 形状耦合。
type AnalyticsDay = ReturnType<DashboardView["plugin"]["store"]["getDay"]>;

export function renderAnalytics(
  view: DashboardView,
  root: HTMLElement,
  section: "all" | "trend" | "folders" | "rhythm" = "all"
): void {
  const keys = view.chartKeys();
  const days = keys.map((key) => view.plugin.store.getDay(key));
  const baseLabel = t(RANGE_OPTIONS.find((range) => range[0] === view.range)?.[1] ?? "");
  // 活跃日不足时 chartKeys 会缩到最近 14 天；把真实窗口写进副标题，避免「近一年」与图幅不符。
  const narrowed = narrowedChartDays(keys.length, view.rangeKeys().length);
  const label = narrowed ? `${baseLabel} · ${tf("聚焦最近 {n} 天", { n: narrowed })}` : baseLabel;

  if (section === "all" || section === "trend") {
    renderTrendSection(view, root, days, label);
  }
  if (section === "all" || section === "folders") {
    renderFoldersSection(view, root, days);
  }
  if (section === "all" || section === "rhythm") {
    renderRhythmSection(view, root, days, keys);
  }
}

function renderTrendSection(view: DashboardView, root: HTMLElement, days: AnalyticsDay[], label: string): void {
    const trend = view.analyticsCard(root, t("写作与时间趋势"), label);
    trend.setAttribute("id", "sd-trend");
    const trendTabs = trend.querySelector(".sd-card-head")?.createDiv({ cls: "sd-trend-tabs" });
    const trendOptions: Array<["writing" | "changes" | "time" | "source", string]> = [
      ["writing", t("每日写作")],
      ["changes", t("写作变化")],
      ["time", t("时间投入")],
      ["source", t("写作来源")],
    ];
    for (const [key, title] of trendOptions) {
      const button = trendTabs?.createEl("button", {
        cls: key === view.trendTab ? "is-active" : "",
        text: title,
      });
      if (button) button.onclick = () => {
        view.trendTab = key;
        view.render();
      };
    }
    const trendContent = trend.createDiv({ cls: "sd-trend-content" });
    if (view.trendTab === "writing") {
      const writingValues = days.map((day) => day.wordsAdded);
      const goal = view.plugin.store.settings.dailyWordGoal || 0;
      const writingMean = mean(writingValues);
      const writingRefs: ChartRef[] = [];
      if (goal > 0) writingRefs.push({ value: goal, label: tf("目标 {n}", { n: goal }), color: "var(--text-accent)" });
      if (writingMean > 0) writingRefs.push({ value: writingMean, label: tf("均值 {n}", { n: Math.round(writingMean) }) });
      appendSvg(trendContent, barChartSvg(writingValues, "var(--interactive-accent)", writingRefs));
    } else if (view.trendTab === "changes") {
      const addedValues = days.map((day) => day.wordsAdded);
      const addedMean = mean(addedValues);
      const changeSeries = [
        { values: addedValues, color: "var(--interactive-accent)", label: t("新增") },
        { values: days.map((day) => day.wordsRemoved), color: "var(--text-faint)", label: t("移除") },
        { values: days.map((day) => day.capturedWords), color: "var(--text-muted)", label: t("捕获") },
      ];
      appendSvg(
        trendContent,
        multiLineSvg(
          changeSeries,
          addedMean > 0 ? [{ value: addedMean, label: tf("新增均值 {n}", { n: Math.round(addedMean) }) }] : []
        )
      );
      renderChartLegend(trendContent, changeSeries);
    } else if (view.trendTab === "time") {
      const activeValues = days.map((day) => day.activeMinutes);
      const activeMean = mean(activeValues);
      const timeSeries = [
        { values: activeValues, color: "var(--interactive-accent)", label: t("活跃") },
        { values: days.map((day) => day.focusMinutes), color: "var(--text-faint)", label: t("专注") },
      ];
      appendSvg(
        trendContent,
        multiLineSvg(
          timeSeries,
          activeMean > 0 ? [{ value: activeMean, label: tf("活跃均值 {n}", { n: Math.round(activeMean) }) }] : []
        )
      );
      renderChartLegend(trendContent, timeSeries);
    } else {
      const totalWords = days.reduce((sum, day) => sum + day.wordsAdded, 0);
      const captured = days.reduce((sum, day) => sum + day.capturedWords, 0);
      const typed = Math.max(0, totalWords - captured);
      const bar = trendContent.createDiv({ cls: "sd-source-bar" });
      bar.createDiv({ cls: "sd-source-typed" }).setCssStyles({
        width: `${totalWords ? (typed / totalWords) * 100 : 0}%`,
      });
      bar.createDiv({ cls: "sd-source-capture" }).setCssStyles({
        width: `${totalWords ? (captured / totalWords) * 100 : 0}%`,
      });
      trendContent.createDiv({ cls: "sd-card-sub", text: tf("逐步写入 {typed} 字 · 大段捕获 {captured} 字", { typed, captured }) });
    }
}

function renderFoldersSection(view: DashboardView, root: HTMLElement, days: AnalyticsDay[]): void {
    const folders = view.analyticsCard(root, t("投入去向"), t("按目录统计（笔记 × 天）"));
    folders.setAttribute("id", "sd-folders");
    const folderTotals = new Map<string, number>();
    for (const day of days) {
      for (const [folder, words] of Object.entries(day.folderWords)) {
        folderTotals.set(folder, (folderTotals.get(folder) ?? 0) + words);
      }
    }
    const sortedFolders = [...folderTotals.entries()].sort((a, b) => b[1] - a[1]);
    const folderWordsTotal = sortedFolders.reduce((sum, [, words]) => sum + words, 0);
    // 目录统计是编辑当时的快照：整体搬迁后旧路径不会重映射，标注出来避免读成当前目录。
    const folderExists = (folder: string): boolean =>
      !folder || folder === "/" || Boolean(view.plugin.app.vault.getAbstractFileByPath(folder));
    const folderList = folders.createDiv({ cls: "sd-folder-list" });
    for (const [index, [folder, words]] of
      (view.foldersExpanded ? sortedFolders.slice(0, 20) : sortedFolders.slice(0, 6)).entries()) {
      const row = folderList.createDiv({ cls: "sd-folder-row" });
      row.createSpan({ cls: "sd-folder-rank", text: String(index + 1) });
      row.createSpan({
        cls: "sd-folder-name",
        text: folderExists(folder) ? folder || "/" : tf("{name}（已移走）", { name: folder }),
        attr: { title: folder || "/" },
      });
      const track = row.createDiv({ cls: "sd-folder-track" });
      const percent = folderWordsTotal > 0 ? (words / folderWordsTotal) * 100 : 0;
      track.createDiv({ cls: "sd-folder-fill" }).setCssStyles({ width: `${percent}%` });
      row.createEl("strong", { text: tf("{words} 字 · {percent}%", { words, percent: percent.toFixed(0) }) });
    }
    if (sortedFolders.length > 6) {
      folders.createEl("button", { text: view.foldersExpanded ? t("收起") : tf("展开其余 {n} 项", { n: sortedFolders.length - 6 }) }).onclick = () => {
        view.foldersExpanded = !view.foldersExpanded;
        view.render();
      };
    }
}

function renderRhythmSection(view: DashboardView, root: HTMLElement, days: AnalyticsDay[], keys: string[]): void {
    const rhythm = view.analyticsCard(root, t("投入节律矩阵"), t("六项指标按天对齐"));
    const rhythmHead = rhythm.querySelector(".sd-card-head");
    const rhythmTabs = rhythmHead?.createDiv({ cls: "sd-trend-tabs" });
    const rhythmOptions: Array<["matrix" | "hours", string]> = [
      ["matrix", t("节律矩阵")],
      ["hours", t("活跃时段")],
    ];
    for (const [key, title] of rhythmOptions) {
      const button = rhythmTabs?.createEl("button", {
        cls: key === view.rhythmTab ? "is-active" : "",
        text: title,
      });
      if (button) button.onclick = () => {
        view.rhythmTab = key;
        view.render();
      };
    }

    if (view.rhythmTab === "hours") {
      const hourly = Array.from({ length: 24 }, (_, hour) =>
        days.reduce((sum, day) => sum + (day.hourlyWords[hour] ?? 0), 0)
      );
      const hourlyMean = mean(hourly);
      appendSvg(rhythm.createDiv({ cls: "sd-chart-slot" }), barChartSvg(
        hourly,
        "var(--interactive-accent)",
        hourlyMean > 0 ? [{ value: hourlyMean, label: tf("均值 {n}", { n: Math.round(hourlyMean) }) }] : []
      ));
      const weekdayHour = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
      for (const key of keys) {
        const day = view.plugin.store.getDay(key);
        const weekday = parseKey(key).getDay();
        for (let hour = 0; hour < 24; hour += 1) weekdayHour[weekday][hour] += day.hourlyWords[hour] ?? 0;
      }
      const hourMax = Math.max(1, ...weekdayHour.flat());
      const pattern = rhythm.createDiv({ cls: "sd-hour-grid" });
      for (let weekday = 0; weekday < 7; weekday += 1) {
        for (let hour = 0; hour < 24; hour += 1) {
          const cell = pattern.createDiv({ cls: "sd-hour-cell" });
          const ratio = weekdayHour[weekday][hour] / hourMax;
          cell.setAttribute("style", `background:var(--interactive-accent);opacity:${ratio > 0 ? 0.1 + ratio * 0.9 : 0.05}`);
        }
      }
      return;
    }

    if (rhythmHead) {
      const toggle = rhythmHead.createEl("button", {
        text: view.rhythmActiveOnly ? t("仅活跃日期") : t("全部日期"),
      });
      toggle.onclick = () => {
        view.rhythmActiveOnly = !view.rhythmActiveOnly;
        view.render();
      };
    }
    const grid = rhythm.createDiv({ cls: "sd-rhythm" });
    const metricKeys = ["contribution", "wordsAdded", "activeMinutes", "focusMinutes", "notesCreated", "tasksCompleted"] as const;
    grid.createDiv({ cls: "sd-rhythm-label", text: t("日期") });
    for (const key of metricKeys) grid.createDiv({ cls: "sd-rhythm-label", text: view.shortMetric(key) });
    const maxima = metricKeys.map((key) => Math.max(1, ...days.map((day) => Number(day[key]) || 0)));
    const rhythmKeys = (view.rhythmActiveOnly
      ? keys.filter((key) => view.plugin.store.getDay(key).contribution > 0)
      : keys
    ).slice(-30);
    for (const key of rhythmKeys) {
      const day = view.plugin.store.getDay(key);
      grid.createDiv({ cls: "sd-rhythm-label", text: key.slice(5) });
      metricKeys.forEach((metric, index) => {
        const value = Number(day[metric]) || 0;
        const cell = grid.createDiv({ cls: `sd-rhythm-cell${value > 0 ? "" : " is-empty"}` });
        cell.setAttribute("style", `background:var(--interactive-accent);opacity:${value > 0 ? 0.1 + 0.9 * (value / maxima[index]) : 0.04}`);
      });
    }
}


export function renderReview(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-text-view", attr: { id: "sd-review-card" } });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("知识复盘 · 本周") });
  const markdown = buildWeeklyReview(view.plugin.store, new Date());
  head.createEl("button", { text: t("复制 Markdown") }).onclick = () => {
    void navigator.clipboard
      .writeText(markdown)
      .then(() => new Notice(t("周复盘已复制")))
      .catch(() => new Notice(t("复制失败，请手动选择文本")));
  };
  const preview = card.createDiv({ cls: "sd-review-preview" });
  void MarkdownRenderer.render(view.plugin.app, markdown, preview, "", view).catch((error) => {
    // 渲染失败时留白会让人以为没有复盘：给出可见错误。
    preview.createDiv({
      cls: "sd-empty",
      text: `${t("复盘渲染失败")}：${error instanceof Error ? error.message : String(error)}`,
    });
  });
}
