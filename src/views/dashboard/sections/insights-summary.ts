/** 知识地层页签的摘要、知识库现状与看板概览。 */
import { getTaskRecord, taskVisible } from "../../../agent/task-state";
import { renderKnowledgeTasks } from "./knowledge-tasks";
import { openKnowledge } from "../../../features/knowledge-tree";
import { knowledgeCategory } from "../../../features/knowledge-state";
import { dateKey, lastNDays } from "../../../utils/dates";
import { mean, ring as ringSvg, sparkline as sparklineSvg } from "../../../utils/charts";
import { summarizeContribution } from "../../../utils/overview-stats";
import { isActiveDay } from "../../../types";
import { normalizeFolder } from "../../../utils/vault";
import { appendSvg } from "../../../utils/dom";
import { RANGE_OPTIONS } from "../constants";
import { t, tf } from "../../../i18n";
import type { DashboardView } from "../../dashboard-view";

function renderStatusItem(grid: HTMLElement, label: string, value: string): void {
  const box = grid.createDiv({ cls: "sd-status-item" });
  box.createDiv({ cls: "sd-mini-label", text: label });
  box.createDiv({ cls: "sd-mini-value", text: value });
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
  const tasks = store.data.memos.filter(memo => taskVisible(getTaskRecord(store.data.agentTasks, memo), memo)).length;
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
      text: t("暂无统计数据（笔记仍在）。若刚重装过插件，可在设置 → 数据备份中用备份恢复统计。"),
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
  const { notes, knowledge: state } = view.agentScan();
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
  if (!state.total) {
    card.createDiv({ cls: "sd-empty", text: t("暂无知识笔记") });
    return;
  }
  const prefix = knowledgeFolder + "/";
  const browser = card.createDiv({ cls: "sd-note-browser" });
  const tools = browser.createDiv({ cls: "sd-library-tools" });
  const query = tools.createEl("input", { type: "search", placeholder: t("搜索知识"), attr: { "aria-label": t("搜索知识") } });
  const category = tools.createEl("select", { attr: { "aria-label": t("知识分类") } });
  category.createEl("option", { value: "", text: t("全部") + " · " + state.total });
  for (const { name, count } of state.categories) {
    category.createEl("option", { value: name, text: (name === "(root)" ? t("根目录") : name) + " · " + count });
  }
  const list = browser.createDiv({ cls: "sd-note-results" });
  const more = browser.createEl("button", { text: t("加载更多") });
  const refresh = () => {
    const term = query.value.trim().toLowerCase();
    const matches = !category.value && !term ? notes : notes.filter(file => (!category.value || knowledgeCategory(file, prefix) === category.value)
      && file.path.slice(prefix.length).toLowerCase().includes(term));
    list.empty();
    if (!matches.length) list.createDiv({ cls: "sd-empty", text: t("暂无匹配记录") });
    let cursor = 0;
    const append = () => {
      for (const file of matches.slice(cursor, cursor + 6)) {
        const link = list.createEl("button", { cls: "sd-note-link", attr: { title: file.path } });
        link.createSpan({ text: file.path.slice(prefix.length).replace(/\.md$/i, "") });
        link.createEl("time", { text: dateKey(new Date(file.mtime)) });
        link.onclick = () => { void openKnowledge(plugin.app, file.path, true); };
        renderKnowledgeTasks(view, list, file.path);
        cursor++;
      }
      more.hidden = cursor >= matches.length;
    };
    more.onclick = append;
    append();
  };
  query.oninput = refresh;
  category.onchange = refresh;
  refresh();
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
  // “有记录/活跃”按任一指标判定，与连续天数同口径；贡献分取整为 0 的日子也算活跃。
  const activeDays = keys.filter((key) => isActiveDay(store.getDay(key))).length;
  const best = summary.bestKey ?? dateKey(new Date());
  const grid = card.createDiv({ cls: "sd-overview-grid" });
  const left = grid.createDiv({ cls: "sd-overview-left" });
  left.createDiv({ cls: "sd-metric-label", text: t("累计贡献分") });
  left.createDiv({ cls: "sd-metric-value", text: String(summary.total) });
  // 与周复盘「未记录日期不视作零」同口径：日均只按有记录的天数计算。
  left.createDiv({ cls: "sd-metric-hint", text: tf("{active} 天有记录 · 日均 {avg} 分（不含空天）", { active: activeDays, avg: activeDays ? Math.round(summary.total / activeDays) : 0 }) });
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
  mini(t("活跃天数"), `${activeDays} / ${keys.length}`, t("有记录的日子"), ringSvg(activeDays, keys.length));
  mini(t("当前连续"), tf("{n} 天", { n: view.currentStreak() }), tf("最长 {n} 天 · 按全部历史", { n: view.longestStreak() }));
  const investedMinutes = keys.reduce((sum, key) => sum + (store.getDay(key).activeMinutes + store.getDay(key).focusMinutes), 0);
  // 活跃估算与专注计时是两套独立采集：专注那段时间通常也落在 5 分钟活跃桶里，
  // 两者相加会把同一段时间算两遍，所以标题与提示都写明它不是可加总的净时长。
  mini(t("活跃与专注合计"), tf("{n} 小时", { n: Math.round(investedMinutes / 60 * 10) / 10 }), t("活跃估算（5 分钟桶）+ 专注计时；同一段专注可能同时计入两者，不是净时长"));
  mini(t("最高的一天"), summary.bestValue > 0 ? String(summary.bestValue) : "—", best);
}
