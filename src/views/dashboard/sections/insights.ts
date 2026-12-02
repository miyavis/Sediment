/** 知识地层页签的渲染逻辑。所有共享状态/方法通过 view 访问。 */
import { MarkdownRenderer, Notice } from "obsidian";
import { buildWeeklyReview } from "../../../features/review";
import { scanKnowledgeState } from "../../../features/knowledge-state";
import { isAgentTodoMemo } from "../../../features/memo";
import { addDays, dateKey, lastNDays, parseKey } from "../../../utils/dates";
import {
  barChart as barChartSvg,
  escapeAttr,
  mean,
  multiLine as multiLineSvg,
  ring as ringSvg,
  sparkline as sparklineSvg,
  type ChartRef,
} from "../../../utils/charts";
import { METRICS } from "../../../types";
import { t, tf } from "../../../i18n";
import { aggregateStrata, recentStrataRange, type StrataMonth } from "../../../utils/strata";
import { narrowedChartDays, summarizeContribution } from "../../../utils/overview-stats";
import { normalizeFolder } from "../../../utils/vault";
import { appendSvg } from "../../../utils/dom";
import { RANGE_OPTIONS, WEEKDAYS, startOfWeekFor } from "../constants";
import type { DashboardView } from "../../dashboard-view";

function renderStatusItem(grid: HTMLElement, label: string, value: string): void {
  const box = grid.createDiv({ cls: "sd-status-item" });
  box.createDiv({ cls: "sd-mini-label", text: label });
  box.createDiv({ cls: "sd-mini-value", text: value });
}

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
  if (!view.plugin.store.settings.showMoonPhase && view.insightsSection === "moon") view.insightsSection = "wheel";
  for (const [key, label] of sections) {
    // 所有入口都保留：窄屏由 CSS 横向滚动承载，不静默阉割功能。
    const button = subnav.createEl("button", {
      cls: key === view.insightsSection ? "is-active" : "",
      text: label,
    });
    button.onclick = () => {
      view.insightsSection = key;
      view.render();
    };
  }

  const content = body.createDiv({ cls: "sd-insight-content" });
  if (view.insightsSection === "strata") {
    renderStrata(view, content);
    // 热力图降为附属：默认折叠，展开后仍是完整的 WAI-ARIA grid。
    const folded = content.createEl("details", { cls: "sd-strata-heatmap" });
    folded.open = view.strataHeatmapOpen;
    folded.ontoggle = () => {
      view.strataHeatmapOpen = folded.open;
    };
    folded.createEl("summary", { text: t("年度活跃热力图（附属）") });
    renderHeatmap(view, folded);
    // 原「脉冲概览」并入地层页：摘要 + 知识现状常驻，详细图表按需展开。
    renderInsightsSummary(view, content);
    renderKnowledgeState(view, content);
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

export function renderInsightsSummary(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-insight-summary" });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("本周摘要") });
  head.createEl("button", {
    text: view.insightsExpanded ? t("收起详细图表") : t("展开详细图表"),
  }).onclick = () => {
    view.insightsExpanded = !view.insightsExpanded;
    view.render();
  };
  const store = view.plugin.store;
  const week = lastNDays(7);
  const contribution = week.reduce((sum, key) => sum + store.getDay(key).contribution, 0);
  const words = week.reduce((sum, key) => sum + store.getDay(key).wordsAdded, 0);
  const pending = store.data.memos.filter((memo) => !memo.converted && !memo.archived).length;
  const tasks = store.data.memos.filter(isAgentTodoMemo).length;
  const grid = card.createDiv({ cls: "sd-status-grid" });
  const item = (label: string, value: string) => renderStatusItem(grid, label, value);
  item(t("近 7 天贡献"), String(contribution));
  item(t("近 7 天新增词"), String(words));
  item(t("未处理速记"), String(pending));
  item(t("Agent 待办"), String(tasks));
  card.createDiv({
    cls: "sd-card-sub",
    text: t("新增词与贡献分仅统计人工写作；AI 写入字数列在地层「AI 写」层。"),
  });
  // 重装/数据重置后 days 为空但笔记仍在：解释口径不一致，避免用户误以为统计坏了。
  if (Object.keys(store.data.days ?? {}).length === 0) {
    card.createDiv({
      cls: "sd-stats-missing-hint",
      text: t("暂无统计数据（笔记仍在）。若刚重装过插件，可在设置 → 数据备份中用快照恢复统计。"),
    });
  }
  if (!view.insightsExpanded) {
    card.createDiv({ cls: "sd-card-sub", text: t("详细图表与年度画像已收起，点击右上角展开。") });
  }
}

/** 知识库现状：实时扫描，删除/移动立即反映；与历史活动统计口径互补。 */
export function renderKnowledgeState(view: DashboardView, root: HTMLElement): void {
  const plugin = view.plugin;
  // 空目录会被扫描器当成「整个库」，清空设置时各项数字会虚高，故直接不渲染。
  const knowledgeFolder = normalizeFolder(plugin.store.settings.knowledgeFolder);
  if (!knowledgeFolder) return;
  const state = scanKnowledgeState(view.agentScan().files, knowledgeFolder);
  const card = root.createDiv({ cls: "sd-card sd-knowledge-state" });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("知识库现状") });
  head.createDiv({
    cls: "sd-card-sub",
    text: t("实时扫描，与历史活动统计口径不同：删除/移动会立即反映在这里。"),
  });
  const grid = card.createDiv({ cls: "sd-status-grid" });
  const item = (label: string, value: string) => renderStatusItem(grid, label, value);
  item(t("知识笔记"), String(state.total));
  item(t("待审草稿"), String(state.drafts));
  item(t("已采纳"), String(state.accepted));
  item(t("未标状态"), String(state.unstatused));
  item(t("来源未登记"), String(state.unregistered));
  if (state.lastUpdated) item(t("最近更新"), state.lastUpdated);
  if (state.unstatused > 0) {
    card.createDiv({
      cls: "sd-card-sub",
      text: tf("{n} 篇未标状态，不计入草稿/已采纳。", { n: state.unstatused }),
    });
  }
  if (state.categories.length > 0) {
    card.createDiv({
      cls: "sd-card-sub",
      text: state.categories
        .slice(0, 6)
        .map((category) => `${category.name} ${category.count}`)
        .join(" · "),
    });
  }
}

export function renderOverview(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-overview", attr: { id: "sd-overview" } });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("看板概览") });
  head.createDiv({ cls: "sd-card-sub", text: `${t("近")} ${t(RANGE_OPTIONS.find((r) => r[0] === view.range)?.[1] ?? "")} · ${t("可靠记录")}` });

  const ranges = card.createDiv({ cls: "sd-ranges" });
  for (const [key, label] of RANGE_OPTIONS) {
    const button = ranges.createEl("button", {
      cls: `sd-range ${key === view.range ? "is-active" : ""}`,
      text: t(label),
    });
    button.onclick = () => {
      view.range = key;
      view.render();
    };
  }

  // 概览始终按贡献分聚合：不随热力图指标（如专注分钟）漂移，标签与数字保持一致。
  const store = view.plugin.store;
  const keys = view.rangeKeys();
  const summary = summarizeContribution(keys, (key) => store.getDay(key).contribution);
  const best = summary.bestKey ?? dateKey(new Date());
  const grid = card.createDiv({ cls: "sd-overview-grid" });
  const left = grid.createDiv({ cls: "sd-overview-left" });
  left.createDiv({ cls: "sd-metric-label", text: t("累计贡献分") });
  left.createDiv({ cls: "sd-metric-value", text: String(summary.total) });
  // 与周复盘「未记录日期不视作零」同口径：日均只按有记录的天数计算。
  left.createDiv({ cls: "sd-metric-hint", text: tf("{active} 天有记录 · 日均 {avg} 分（不含空天）", { active: summary.active, avg: summary.active ? Math.round(summary.total / summary.active) : 0 }) });
  const overviewValues = keys.map((key) => store.getDay(key).contribution);
  const overviewMean = mean(overviewValues);
  appendSvg(
    left,
    sparklineSvg(
      overviewValues,
      overviewMean > 0 ? [{ value: overviewMean, label: tf("均值 {n}", { n: Math.round(overviewMean) }) }] : []
    )
  );

  const right = grid.createDiv({ cls: "sd-overview-right" });
  const mini = (label: string, value: string, hint: string, ring?: string): void => {
    const item = right.createDiv({ cls: "sd-mini" });
    item.createDiv({ cls: "sd-mini-label", text: label });
    item.createDiv({ cls: "sd-mini-value", text: value });
    item.createDiv({ cls: "sd-mini-hint", text: hint });
    if (ring) appendSvg(item.createDiv({ cls: "sd-mini-ring" }), ring);
  };
  mini(t("活跃天数"), `${summary.active} / ${keys.length}`, t("有记录的日子"), ringSvg(summary.active, keys.length));
  mini(t("当前连续"), tf("{n} 天", { n: view.currentStreak() }), tf("最长 {n} 天 · 按全部历史", { n: view.longestStreak() }));
  const investedMinutes = keys.reduce((sum, key) => sum + (store.getDay(key).activeMinutes + store.getDay(key).focusMinutes), 0);
  mini(t("投入时间"), tf("{n} 小时", { n: Math.round(investedMinutes / 60 * 10) / 10 }), t("活跃估算（5 分钟桶）+ 专注计时"));
  mini(t("最高的一天"), summary.bestValue > 0 ? String(summary.bestValue) : "—", best);
}

/** 折线图图例（DOM 层：色点 + 文字）。series 未带 label 时不渲染，保持旧调用方外观不变。 */
function renderChartLegend(root: HTMLElement, series: Array<{ color: string; label?: string }>): void {
  const labeled = series.filter((item) => item.label);
  if (labeled.length === 0) return;
  // 读屏信息已由 SVG aria-label 汇总，图例仅供视觉对照，避免重复播报。
  const legend = root.createDiv({ cls: "sd-chart-legend", attr: { "aria-hidden": "true" } });
  for (const item of labeled) {
    const entry = legend.createSpan({ cls: "sd-chart-legend-item" });
    entry.createSpan({ cls: "sd-chart-legend-dot", attr: { style: `background:${item.color}` } });
    entry.createSpan({ text: item.label ?? "" });
  }
}

/** 地层剖面的四个沉积层（自上而下）：人写 / AI 写 / 任务 / 专注。
 *  取色全部走 Obsidian 主题变量，深浅主题自动适配；与图标「层理+日月」同源。 */
const STRATA_LAYERS: Array<{ key: keyof Omit<StrataMonth, "month">; color: string; label: string }> = [
  { key: "human", color: "var(--interactive-accent)", label: "人写" },
  { key: "agent", color: "var(--text-accent)", label: "AI 写" },
  { key: "tasks", color: "var(--text-muted)", label: "任务" },
  { key: "focus", color: "var(--text-faint)", label: "专注" },
];

const STRATA_MONTHS = 12;

/**
 * 知识地层主视图：按月堆叠的地层横截面。
 * 每层横跨时间轴（左旧右新），层厚按该层当月量归一；越久远的月份透明度越低，
 * 呼应图标里向下渐沉的层理。悬停月份列显示四类明细（复用热力图 tooltip 生命周期）。
 */
export function renderStrata(view: DashboardView, root: HTMLElement): void {
  view.hideHeatTooltip();
  const store = view.plugin.store;
  const months = aggregateStrata(
    { days: store.data.days },
    recentStrataRange(STRATA_MONTHS)
  );
  const card = root.createDiv({ cls: "sd-card sd-strata", attr: { id: "sd-strata" } });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("知识地层剖面") });
  head.createDiv({ cls: "sd-card-sub", text: tf("近 {n} 个月 · 人 / AI / 任务 / 专注按月沉积。「AI 写」仅统计经本地 API/MCP 的写入；绕过 API 的直写计入人写。", { n: months.length }) });

  // 专注时长采集：番茄钟不再是独立效率功能，而是地层「专注层」的数据源。
  if (store.settings.focusTrackingEnabled) {
    const focusRow = card.createDiv({ cls: "sd-strata-focus" });
    const button = focusRow.createEl("button", {
      cls: "sd-pomodoro-button",
      attr: { title: t("完成后计入当日专注分钟与知识地层的专注层。") },
    });
    button.onclick = () => {
      const pomodoro = view.plugin.pomodoro;
      if (pomodoro.state().disabled) pomodoro.takeOver();
      else pomodoro.toggle();
    };
    const skip = focusRow.createEl("button", { cls: "sd-pomodoro-skip", text: t("跳过") });
    skip.onclick = () => view.plugin.pomodoro.skip();
    focusRow.createSpan({
      cls: "sd-card-sub",
      text: t("专注时长会计入当日统计与地层专注层。"),
    });
    view.updatePomodoroButton();
  } else {
    for (const month of months) month.focus = 0;
  }

  const totals = months.reduce(
    (sum, month) => ({
      human: sum.human + month.human,
      agent: sum.agent + month.agent,
      tasks: sum.tasks + month.tasks,
      focus: sum.focus + month.focus,
    }),
    { human: 0, agent: 0, tasks: 0, focus: 0 }
  );
  if (totals.human + totals.agent + totals.tasks + totals.focus === 0) {
    card.createDiv({ cls: "sd-empty", text: t("还没有沉积记录：写点笔记、勾掉待办或完成一轮专注，地层会随月份生长。") });
    return;
  }

  const width = 900;
  const labelW = 64;
  const plotW = width - labelW - 8;
  const colW = plotW / months.length;
  const bandH = 54;
  const bandGap = 10;
  const topPad = 8;
  const bandsH = STRATA_LAYERS.length * bandH + (STRATA_LAYERS.length - 1) * bandGap;
  const height = topPad + bandsH + 20;
  const ageOpacity = (index: number): number =>
    months.length > 1 ? 0.5 + (0.5 * index) / (months.length - 1) : 1;

  const bands = STRATA_LAYERS.map((layer, bandIndex) => {
    const bandTop = topPad + bandIndex * (bandH + bandGap);
    const values = months.map((month) => month[layer.key]);
    const max = Math.max(1, ...values);
    const rects = months
      .map((month, index) => {
        const value = month[layer.key];
        const thickness = value > 0 ? Math.max(3, (value / max) * (bandH - 8)) : 2;
        const x = labelW + index * colW + 2;
        const y = bandTop + bandH - thickness;
        const opacity = value > 0 ? ageOpacity(index).toFixed(2) : "0.18";
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(colW - 4).toFixed(1)}" height="${thickness.toFixed(1)}" rx="2" fill="${layer.color}" opacity="${opacity}"/>`;
      })
      .join("");
    const bedding = `<line x1="${labelW}" y1="${bandTop + bandH}" x2="${width - 8}" y2="${bandTop + bandH}" stroke="var(--background-modifier-border)" stroke-width="1"/>`;
    const label = `<text x="${labelW - 8}" y="${bandTop + bandH / 2}" text-anchor="end" dominant-baseline="middle" font-size="10" fill="var(--text-muted)">${t(layer.label)}</text>`;
    return `${bedding}${rects}${label}`;
  }).join("");

  const monthLabels = months
    .map((month, index) => {
      const mm = month.month.slice(5);
      const text = index === 0 || mm === "01" ? month.month.slice(2) : tf("{n}月", { n: Number(mm) });
      const x = labelW + index * colW + colW / 2;
      return `<text x="${x.toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="9" fill="var(--text-faint)">${text}</text>`;
    })
    .join("");

  const hits = months
    .map(
      (month, index) =>
        `<rect class="sd-strata-hit" data-index="${index}" x="${(labelW + index * colW).toFixed(1)}" y="${topPad}" width="${colW.toFixed(1)}" height="${bandsH}" tabindex="0" role="button" aria-label="${escapeAttr(
          `${month.month} · ${tf("人写 {human} 字 · AI 写 {agent} 字", { human: month.human, agent: month.agent })} · ${tf("完成任务 {tasks} 个 · 专注 {focus} 分钟", { tasks: month.tasks, focus: month.focus })}`
        )}"/>`
    )
    .join("");

  const ariaLabel = tf("地层剖面：{months} 个月，人写 {human} 字，AI 写 {agent} 字，完成任务 {tasks} 个，专注 {focus} 分钟", {
    months: months.length,
    ...totals,
  });
  const slot = card.createDiv({ cls: "sd-strata-slot" });
  appendSvg(
    slot,
    `<svg class="sd-strata-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">${bands}${monthLabels}${hits}</svg>`
  );

  const showTip = (event: MouseEvent, month: StrataMonth): void => {
    view.hideHeatTooltip();
    const doc = slot.ownerDocument;
    const tip = doc.body.createDiv({ cls: "sd-heat-tooltip" });
    tip.createDiv({ cls: "sd-tip-date", text: month.month });
    tip.createDiv({ cls: "sd-tip-metric", text: tf("人写 {human} 字 · AI 写 {agent} 字", { human: month.human, agent: month.agent }) });
    tip.createDiv({ cls: "sd-tip-metric", text: tf("完成任务 {tasks} 个 · 专注 {focus} 分钟", { tasks: month.tasks, focus: month.focus }) });
    doc.body.appendChild(tip);
    view.heatTooltip = tip;
    view.moveHeatTooltip(event);
  };
  slot.querySelectorAll(".sd-strata-hit").forEach((el) => {
    const month = months[Number(el.getAttribute("data-index"))];
    if (!month) return;
    el.addEventListener("mouseenter", (event) => showTip(event as MouseEvent, month));
    el.addEventListener("mousemove", (event) => view.moveHeatTooltip(event as MouseEvent));
    el.addEventListener("mouseleave", () => view.hideHeatTooltip());
    // 键盘可达：Tab 聚焦月份列时按矩形位置显示同款明细，失焦收起。
    el.addEventListener("focus", () => {
      const box = el.getBoundingClientRect();
      showTip({ clientX: box.left + box.width / 2, clientY: box.top } as MouseEvent, month);
    });
    el.addEventListener("blur", () => view.hideHeatTooltip());
  });

  // 读屏信息已由 SVG aria-label 汇总，图例仅供视觉对照（renderChartLegend 内置 aria-hidden）。
  renderChartLegend(card, STRATA_LAYERS.map((layer) => ({ color: layer.color, label: t(layer.label) })));
  card.createDiv({ cls: "sd-card-sub sd-strata-hint", text: t("层厚按当月量归一，越久远的月份色泽越沉。") });
  card.createDiv({ cls: "sd-card-sub", text: t("AI 写按每次提交的字数累计，覆盖式重写会重复计入；贡献分不含 AI 字。") });
}

export function renderHeatmap(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-heatmap", attr: { id: "sd-heatmap" } });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("年度活跃") });
  head.createDiv({ cls: "sd-card-sub", text: `${t("近 53 周")} · ${view.metricLabel()}` });

  const metrics = card.createDiv({ cls: "sd-metrics" });
  for (const metric of METRICS) {
    const button = metrics.createEl("button", {
      cls: `sd-metric-tab ${metric.key === view.metric ? "is-active" : ""}`,
      text: t(metric.label),
      attr: { title: t(metric.hint) },
    });
    button.onclick = () => {
      view.metric = metric.key;
      view.plugin.store.settings.heatmapMetric = metric.key;
      void view.plugin.saveSettings();
      view.render();
    };
  }

  const store = view.plugin.store;
  const weekStart = store.settings.weekStart;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = addDays(startOfWeekFor(today, weekStart), -52 * 7);
  const wrap = card.createDiv({ cls: "sd-heatmap-wrap" });
  const grid = wrap.createDiv({ cls: "sd-grid" });
  const labels = grid.createDiv({ cls: "sd-weekdays" });
  for (let row = 0; row < 7; row += 1) {
    const weekday = (row + weekStart) % 7;
    labels.createDiv({ cls: "sd-weekday", text: row % 2 === 0 ? t(WEEKDAYS[weekday]) : "" });
  }
  const main = grid.createDiv({ cls: "sd-main" });
  const months = main.createDiv({ cls: "sd-months" });
  const columns = main.createDiv({ cls: "sd-columns" });
  const cells: Array<{ key: string; value: number; date: Date; el: HTMLElement }> = [];

  for (let week = 0; week < 53; week += 1) {
    const column = columns.createDiv({ cls: "sd-col", attr: { role: "row" } });
    for (let day = 0; day < 7; day += 1) {
      const date = addDays(start, week * 7 + day);
      const key = dateKey(date);
      const record = store.getDay(key);
      const cellValue = Number(record[view.metric]) || 0;
      const element = column.createDiv({
        cls: `sd-cell${view.selected === key ? " is-selected" : ""}`,
        attr: {
          "data-date": key,
          role: "gridcell",
          "aria-selected": view.selected === key ? "true" : "false",
          tabindex: "-1",
        },
      });
      if (date > today) {
        element.addClass("sd-future");
        element.setAttribute("aria-disabled", "true");
      } else {
        element.setAttribute("aria-label", `${key} · ${view.metricLabel()} ${cellValue}`);
        element.onclick = () => {
          view.hideHeatTooltip();
          view.selected = key;
          view.pendingFocusDate = key;
          view.render();
        };
        element.onmouseenter = (event) => view.showHeatTooltip(event, key);
        element.onmousemove = (event) => view.moveHeatTooltip(event);
        element.onmouseleave = () => view.hideHeatTooltip();
      }
      cells.push({ key, value: cellValue, date, el: element });
    }
  }
  for (const cell of cells) {
    if (cell.date.getDate() !== 1) continue;
    const column = Math.floor((cell.date.getTime() - start.getTime()) / (7 * 86400000));
    if (column < 0 || column >= 53) continue;
    const label = months.createDiv({ cls: "sd-month", text: tf("{n}月", { n: cell.date.getMonth() + 1 }) });
    label.setCssStyles({ gridColumn: String(column + 1) });
  }
  const max = Math.max(1, ...cells.map((cell) => cell.value));
  for (const cell of cells) {
    const level = cell.value <= 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((cell.value / max) * 4)));
    cell.el.addClass(`sd-lvl-${level}`);
    // 原生 title 已移除：悬停明细由自定义 tooltip 覆盖，读屏走格子 aria-label，避免双重提示。
  }
  const legend = wrap.createDiv({ cls: "sd-legend" });
  legend.createSpan({ text: t("少") });
  for (let level = 0; level <= 4; level += 1) legend.createDiv({ cls: `sd-cell sd-lvl-${level}` });
  legend.createSpan({ text: t("多") });

  const selectable = cells.filter((cell) => !cell.el.hasClass("sd-future"));
  const focusKey =
    view.selected && selectable.some((cell) => cell.key === view.selected)
      ? view.selected
      : selectable[selectable.length - 1]?.key;
  for (const cell of selectable) cell.el.setAttribute("tabindex", cell.key === focusKey ? "0" : "-1");
  columns.setAttribute("role", "grid");
  columns.setAttribute("aria-label", t("年度活跃热力图，方向键移动，回车选中"));
  columns.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement;
    const index = cells.findIndex((cell) => cell.el === target);
    if (index < 0) return;
    const deltas: Record<string, number> = { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 };
    if (event.key in deltas) {
      event.preventDefault();
      const next = index + deltas[event.key];
      if (next < 0 || next >= cells.length || cells[next].el.hasClass("sd-future")) return;
      cells[index].el.setAttribute("tabindex", "-1");
      cells[next].el.setAttribute("tabindex", "0");
      cells[next].el.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      view.hideHeatTooltip();
      view.selected = cells[index].key;
      view.pendingFocusDate = cells[index].key;
      view.render();
    }
  });

  if (view.selected) {
    const day = store.getDay(view.selected);
    const detail = card.createDiv({ cls: "sd-day-detail" });
    detail.createDiv({ cls: "sd-day-head", text: view.selected });
    const rows: Array<[string, number]> = [
      ["贡献分", day.contribution],
      ["新增词", day.wordsAdded],
      ["AI 新增词", day.aiWordsAdded],
      ["编辑会话", day.edits],
      ["新建笔记", day.notesCreated],
      ["完成任务", day.tasksCompleted],
    ];
    for (const [label, value] of rows) {
      const item = detail.createDiv({ cls: "sd-day-item" });
      item.createDiv({ cls: "sd-detail-label", text: t(label) });
      item.createEl("strong", { text: String(value) });
    }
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

export function renderYearly(view: DashboardView, root: HTMLElement): void {
  const year = new Date().getFullYear();
  const entries = Object.entries(view.plugin.store.data.days).filter(([key]) => key.startsWith(`${year}-`));
  const card = view.analyticsCard(root, t("年度画像"), tf("{year} 年", { year }));
  card.setAttribute("id", "sd-yearly");

  if (view.insightsSection === "wheel") {
    const petals = entries
      .map(([key, day]) => {
        const dayOfYear = Math.floor((parseKey(key).getTime() - new Date(year, 0, 0).getTime()) / 86400000);
        const angle = (dayOfYear / 365) * Math.PI * 2 - Math.PI / 2;
        const length = 14 + Math.min(54, day.contribution * 3);
        const x1 = 110 + Math.cos(angle) * 36;
        const y1 = 110 + Math.sin(angle) * 36;
        const x2 = 110 + Math.cos(angle) * (36 + length);
        const y2 = 110 + Math.sin(angle) * (36 + length);
        const color = day.contribution > 0 ? "var(--interactive-accent)" : "var(--background-modifier-border)";
        return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`;
      })
      .join("");
    const tracks = [
      `<circle cx="110" cy="110" r="36" fill="none" stroke="var(--background-modifier-border)" stroke-width="1"/>`,
      `<circle cx="110" cy="110" r="72" fill="none" stroke="var(--background-modifier-border)" stroke-width="1" stroke-dasharray="3 5"/>`,
      `<circle cx="110" cy="110" r="108" fill="none" stroke="var(--background-modifier-border)" stroke-width="1"/>`,
    ].join("");
    const monthTicks = Array.from({ length: 12 }, (_, month) => {
      const angle = (month / 12) * Math.PI * 2 - Math.PI / 2;
      const inner = 106;
      const outer = 116;
      const x1 = 110 + Math.cos(angle) * inner;
      const y1 = 110 + Math.sin(angle) * inner;
      const x2 = 110 + Math.cos(angle) * outer;
      const y2 = 110 + Math.sin(angle) * outer;
      const lx = 110 + Math.cos(angle) * 124;
      const ly = 110 + Math.sin(angle) * 124;
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--background-modifier-border)" stroke-width="1"/><text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-size="9" text-anchor="middle" dominant-baseline="middle" fill="var(--text-faint)">${tf("{n}月", { n: month + 1 })}</text>`;
    }).join("");
    const watermark = `<text x="110" y="116" text-anchor="middle" font-size="26" font-weight="600" fill="var(--text-faint)" opacity="0.18">${year}</text>`;
    appendSvg(card.createDiv({ cls: "sd-chart-slot" }), `<svg viewBox="0 0 220 220" class="sd-wheel" role="img" aria-label="${escapeAttr(`${t("年轮")} · ${tf("{year} 年", { year })}`)}">${tracks}${monthTicks}${watermark}${petals}</svg>`);
    return;
  }

  if (view.insightsSection === "fingerprint") {
    const fingerprintSvg = Array.from({ length: 12 }, (_, month) => {
      const bars = Array.from({ length: 31 }, (_, index) => {
        const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
        const value = view.plugin.store.getDay(key).contribution;
        return `<rect x="${index * 13}" y="${month * 20}" width="9" height="13" rx="2" fill="var(--interactive-accent)" opacity="${value > 0 ? 0.2 + Math.min(0.8, value / 12) : 0.06}"/>`;
      }).join("");
      return `<text x="0" y="${month * 20 + 11}" font-size="9" fill="var(--text-faint)">${month + 1}</text>${bars}`;
    }).join("");
    appendSvg(card.createDiv({ cls: "sd-chart-slot" }), `<svg viewBox="0 0 420 248" class="sd-fingerprint" role="img" aria-label="${escapeAttr(`${t("知识指纹")} · ${t("每天一根色条")}`)}">${fingerprintSvg}</svg>`);
    return;
  }

  for (let month = 0; month < 12; month += 1) {
    const section = card.createDiv({ cls: "sd-calendar-month" });
    section.createDiv({ cls: "sd-calendar-title", text: tf("{n} 月", { n: month + 1 }) });
    const grid = section.createDiv({ cls: "sd-calendar-grid" });
    for (let day = 1; day <= new Date(year, month + 1, 0).getDate(); day += 1) {
      const date = new Date(year, month, day);
      const value = view.plugin.store.getDay(dateKey(date)).contribution;
      const cell = grid.createDiv({ cls: "sd-calendar-cell", attr: { title: `${dateKey(date)} · ${tf("{n} 分", { n: value })}` } });
      cell.createDiv({ cls: "sd-calendar-moon", text: view.moonGlyph(date) });
      cell.createDiv({ cls: "sd-calendar-value", text: value > 0 ? String(value) : "·" });
    }
  }
}

export function renderReview(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-text-view", attr: { id: "sd-review-card" } });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("知识复盘 · 本周") });
  const markdown = buildWeeklyReview(view.plugin.store, new Date());
  head.createEl("button", { text: t("复制 Markdown") }).onclick = () => {
    void navigator.clipboard.writeText(markdown).then(() => new Notice(t("周复盘已复制")));
  };
  const preview = card.createDiv({ cls: "sd-review-preview" });
  void MarkdownRenderer.render(view.plugin.app, markdown, preview, "", view);
}
