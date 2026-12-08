/** 知识地层页签的图表渲染：地层剖面、年度热力图与图例。 */
import { addDays, dateKey } from "../../../utils/dates";
import { escapeAttr } from "../../../utils/charts";
import { METRICS } from "../../../types";
import { t, tf } from "../../../i18n";
import { aggregateStrata, recentStrataRange, type StrataMonth } from "../../../utils/strata";
import { appendSvg } from "../../../utils/dom";
import { WEEKDAYS, startOfWeekFor } from "../constants";
import type { DashboardView } from "../../dashboard-view";

export function renderChartLegend(root: HTMLElement, series: Array<{ color: string; label?: string }>): void {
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
    const label = `<text x="${labelW - 8}" y="${bandTop + bandH / 2}" text-anchor="end" dominant-baseline="middle" font-size="10" fill="var(--text-muted)">${escapeAttr(t(layer.label))}</text>`;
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
      // 页签选择只留在视图内存态：写回设置会让「设置里的默认指标」被上次的选择覆盖。
      view.metric = metric.key;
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
    const rows: Array<{ key: string; label: string; value: number }> = [
      { key: "contribution", label: "贡献分", value: day.contribution },
      { key: "wordsAdded", label: "新增词", value: day.wordsAdded },
      { key: "aiWordsAdded", label: "AI 新增词", value: day.aiWordsAdded },
      { key: "edits", label: "编辑会话", value: day.edits },
      { key: "notesCreated", label: "新建笔记", value: day.notesCreated },
      { key: "tasksCompleted", label: "完成任务", value: day.tasksCompleted },
    ];
    // 明细跟随所选指标：固定六项里没有的指标（如「专注分钟」）按 METRICS 的口径补一行，
    // 免得热力图选中某个指标后，明细面板里根本读不到它的数值。
    if (!rows.some((row) => row.key === view.metric)) {
      const def = METRICS.find((metric) => metric.key === view.metric);
      rows.push({ key: view.metric, label: def?.label ?? view.metric, value: Number(day[view.metric]) || 0 });
    }
    for (const row of rows) {
      const item = detail.createDiv({ cls: "sd-day-item", attr: { "data-metric": row.key } });
      item.createDiv({ cls: "sd-detail-label", text: t(row.label) });
      item.createEl("strong", { text: String(row.value) });
    }
  }
}
