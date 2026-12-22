/** 工作日志与变更时间线：调用 → 挂起 → 审批 → 快照，可按 Agent/路径过滤。 */
import { Notice, TFile } from "obsidian";
import { DiffModal } from "../../../ui/diff-modal";
import { readBackupResult } from "../../../features/audit";
import {
  buildChangeTimeline,
  groupChangeTimeline,
  timelineActionKey,
  timelineCells,
  timelineRangeStart,
  type ChangeTimelineEvent,
  type TimelineGroup,
  type TimelineRange,
} from "../../../features/change-timeline";
import { DEFAULT_EXPORT_OPTIONS, exportData } from "../../../features/export";
import { addDays, dateKey, localStamp } from "../../../utils/dates";
import { t, tf } from "../../../i18n";
import type { DashboardView } from "../../dashboard-view";
import { toolDisplayName } from "../review-queue";
import { DECISIONS_CAP } from "../../../data/store";

/** 数据备份恢复已挪至设置页备份分区（低频维护操作不占审核页），见 ui/settings-backup.ts。 */

/** 时间线写入链的展开状态，按视图实例存续（视图销毁即回收）。 */
const expandedByView = new WeakMap<DashboardView, Set<string>>();

export function renderWorkLogs(view: DashboardView, root: HTMLElement): void {
  const logs = view.plugin.store.data.workLogs.slice(0, 10);
  // 空状态用紧凑卡样式，与工坊审核卡保持一致；有日志时走正常卡片。
  const card = root.createDiv({ cls: logs.length === 0 ? "sd-card sd-card-empty" : "sd-card" });
  card.createDiv({ cls: "sd-card-title", text: t("智能体工作日志") });
  if (logs.length === 0) {
    card.createDiv({ cls: "sd-card-sub", text: t("还没有工作日志。") });
    return;
  }
  const list = card.createDiv({ cls: "sd-feed-list" });
  for (const log of logs) {
    const row = list.createDiv({ cls: "sd-feed-row" });
    row.createSpan({ text: `${log.date} ${log.time} · ${log.agent}` });
    row.createEl("strong", { text: log.task });
  }
}

/** 变更时间线：调用 → 挂起 → 审批 → 快照，按 Agent / 路径过滤。 */
export function renderChangeTimeline(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-timeline" });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("变更时间线") });
  head.createDiv({
    cls: "sd-card-sub",
    text: t("谁、何时、改了什么、哈希、审批决定与快照，按时间倒序。"),
  });
  head.createDiv({
    cls: "sd-card-sub",
    text: tf("保留最近 {calls} 次调用、{decisions} 条审批决定、{snapshots} 份快照；更早的记录会先归档到库内再清理。", {
      calls: view.plugin.store.settings.retentionCalls,
      decisions: DECISIONS_CAP,
      snapshots: view.plugin.store.settings.retentionSnapshots,
    }),
  });
  const exportButton = head.createEl("button", { cls: "sd-timeline-export", text: t("导出审计包") });
  exportButton.onclick = () => {
    exportButton.disabled = true;
    void exportData(view.plugin.store, view.plugin.app.vault, { ...DEFAULT_EXPORT_OPTIONS, audit: true })
      .then((path) => {
        new Notice(tf("已导出审计包：{path}", { path }));
        void view.plugin.app.workspace.openLinkText(path, "", false);
      })
      .catch((error) => new Notice(`${t("导出失败")}: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        exportButton.disabled = false;
      });
  };

  const filter = card.createDiv({ cls: "sd-timeline-filter" });
  const rangeSelect = filter.createEl("select", { attr: { "aria-label": t("时间范围") } });
  const ranges: Array<{ value: TimelineRange; label: string }> = [
    { value: "all", label: t("全部时间") },
    { value: "today", label: t("今天") },
    { value: "7d", label: t("近 7 天") },
    { value: "30d", label: t("近 30 天") },
  ];
  for (const item of ranges) rangeSelect.createEl("option", { value: item.value, text: item.label });
  const agentInput = filter.createEl("input", {
    attr: { type: "text", placeholder: t("按 Agent 过滤"), "aria-label": t("按 Agent 过滤") },
  });
  const pathInput = filter.createEl("input", {
    attr: { type: "text", placeholder: t("按路径过滤"), "aria-label": t("按路径过滤") },
  });
  const list = card.createDiv({ cls: "sd-feed-list" });
  const more = card.createEl("button", { cls: "sd-timeline-more", text: t("显示更多") });

  const PAGE = 20;
  let shown = PAGE;
  // 展开状态挂在视图实例上：过滤/分页甚至整页重绘后都保留用户正在看的写入链。
  const expanded = expandedByView.get(view) ?? new Set<string>();
  expandedByView.set(view, expanded);
  const paint = (): void => {
    list.empty();
    const now = new Date();
    const since = timelineRangeStart(rangeSelect.value as TimelineRange, now);
    // 一次构建全量事件，再按时间窗与分页截断；避免每次输入/展开都跑两遍完整时间线。
    const all = buildChangeTimeline(view.plugin.store.data, {
      agent: agentInput.value.trim() || undefined,
      path: pathInput.value.trim() || undefined,
      limit: 0,
    }).filter((event) => since === null || Date.parse(event.time) >= since);
    const groups = groupChangeTimeline(all);
    const visible = groups.slice(0, shown);
    if (visible.length === 0) {
      list.createDiv({ cls: "sd-empty", text: t("暂无审计记录。") });
      more.hide();
      return;
    }
    const todayKey = dateKey(now);
    const yesterdayKey = dateKey(addDays(now, -1));
    let lastDay = "";
    for (const group of visible) {
      const day = dateKey(new Date(group.time));
      if (day !== lastDay) {
        lastDay = day;
        list.createDiv({
          cls: "sd-timeline-day",
          text: day === todayKey ? t("今天") : day === yesterdayKey ? t("昨天") : day,
        });
      }
      timelineGroupRow(view, list, group, expanded);
    }
    if (visible.length < groups.length) more.show(); else more.hide();
  };
  agentInput.oninput = () => { shown = PAGE; paint(); };
  pathInput.oninput = () => { shown = PAGE; paint(); };
  rangeSelect.onchange = () => { shown = PAGE; paint(); };
  more.onclick = () => { shown += PAGE; paint(); };
  paint();
}

/** 单条事件直接渲染成一行；同一 pendingId 的多步事件渲染成可展开的写入链。 */
function timelineGroupRow(
  view: DashboardView,
  parent: HTMLElement,
  group: TimelineGroup,
  expanded: Set<string>
): void {
  if (group.events.length === 1) {
    const row = timelineRow(parent, group.events[0]);
    timelineActions(row, view, group.events[0]);
    return;
  }
  const wrap = parent.createDiv({ cls: "sd-timeline-group" });
  const head = wrap.createEl("button", {
    cls: "sd-feed-row sd-timeline-row sd-timeline-group-head",
    attr: { "aria-expanded": expanded.has(group.key) ? "true" : "false" },
  });
  head.createSpan({
    cls: `sd-audit-badge${group.status === "stale" ? " is-stale" : ""}`,
    text: groupBadge(group),
  });
  // 组头只留「动作 · 时间 · Agent · 文件名」：全路径与工具移入悬停，长路径不再撑爆行宽。
  const name = group.path ? (group.path.split("/").pop() || group.path) : "—";
  head.createSpan({
    text: `${localStamp(group.time).slice(5)} · ${group.agent}`,
    attr: { title: `${group.path || "—"} · ${toolDisplayName(group.tool)}` },
  });
  head.createSpan({ cls: "sd-timeline-name", text: name, attr: { title: group.path || "—" } });
  head.createSpan({ cls: "sd-timeline-summary", text: groupTitle(group) });
  head.createSpan({ cls: "sd-timeline-count", text: tf("{n} 步", { n: group.events.length }) });

  const steps = wrap.createDiv({ cls: "sd-timeline-steps" });
  const sync = (): void => {
    const open = expanded.has(group.key);
    head.setAttribute("aria-expanded", open ? "true" : "false");
    wrap.toggleClass("is-open", open);
    steps.toggleClass("is-hidden", !open);
  };
  head.onclick = () => {
    if (expanded.has(group.key)) expanded.delete(group.key);
    else expanded.add(group.key);
    sync();
  };
  for (const event of group.events) {
    const row = steps.createDiv({ cls: "sd-timeline-step" });
    row.createSpan({
      cls: `sd-audit-badge${event.status === "stale" ? " is-stale" : ""}`,
      text: t(timelineActionKey(event)),
    });
    row.createSpan({ cls: "sd-timeline-step-title", text: stepTitle(event) });
    row.createSpan({
      cls: "sd-timeline-step-meta",
      text: `${localStamp(event.time)} · ${event.agent} · ${toolDisplayName(event.tool)}${event.hash ? ` · sha256:${event.hash.slice(0, 12)}` : ""}${event.snapshotId ? ` · ${t("快照")} ${event.snapshotId}` : ""}${event.reason ? ` · ${event.reason}` : ""}`,
    });
    timelineActions(row, view, event);
  }
  sync();
}

/** 事件级操作：待审写入看差异，审批/快照事件可对比写入前快照，路径存在时可打开笔记。 */
function timelineActions(parent: HTMLElement, view: DashboardView, event: ChangeTimelineEvent): HTMLElement {
  const actions = parent.createSpan({ cls: "sd-timeline-actions" });
  if (event.kind === "pending" && event.pendingId) {
    const record = (view.plugin.store.data.pendingWrites ?? []).find((item) => item.id === event.pendingId);
    if (record && !record.stale) {
      actions.createEl("button", { text: t("查看差异") }).onclick = () => {
        new DiffModal(
          view.plugin.app,
          `${record.path} · ${t("待审写入（只读预览）")}`,
          record.before,
          record.after,
          undefined,
          undefined,
          {
            keep: t("关闭"),
            leftTitle: t("当前内容（未采纳）"),
            rightTitle: t("采纳后内容（未落盘）"),
          },
          {
            agent: record.agent,
            tool: record.tool,
            time: localStamp(record.time),
            hash: record.beforeHash,
          },
          // 只读预览也要标出截断：否则看到的是前 256KB，却会被当成全文。
          { before: record.beforeTruncated, after: record.afterTruncated }
        ).open();
      };
    }
  }
  if (event.snapshotId) {
    actions.createEl("button", { text: t("查看快照") }).onclick = () => {
      openSnapshotDiff(view, event);
    };
  }
  if (event.path) {
    actions.createEl("button", { text: t("打开笔记") }).onclick = () => {
      void view.plugin.app.workspace.openLinkText(event.path, "", false);
    };
  }
  return actions;
}

/** 只读对比：写入前快照 vs 当前版本；不提供恢复/驳回动作，避免在时间线里误改库。 */
function openSnapshotDiff(view: DashboardView, event: ChangeTimelineEvent): void {
  const snapshotId = event.snapshotId ?? "";
  const snapshot = readBackupResult(view.plugin, snapshotId);
  if (!snapshot.ok) {
    new Notice(
      snapshot.reason === "missing"
        ? t("快照已被保留策略清理，无法对比")
        : t("快照读取失败，无法对比")
    );
    return;
  }
  const file = view.plugin.app.vault.getAbstractFileByPath(event.path);
  if (!(file instanceof TFile)) {
    new Notice(t("目标笔记已删除或移动，无法对比"));
    return;
  }
  void view.plugin.app.vault.read(file).then((current) => {
    new DiffModal(
      view.plugin.app,
      `${file.basename} · ${t("快照对比")}`,
      snapshot.content,
      current,
      undefined,
      undefined,
      { keep: t("关闭"), leftTitle: t("快照版本"), rightTitle: t("当前版本") },
      {
        agent: event.agent,
        tool: event.tool,
        time: localStamp(event.time),
        snapshotId,
      }
    ).open();
  }).catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
}

/** 单条行内只留「动作 · 时间 · 文件名」：全路径、Agent、工具与哈希移入悬停（timelineCells）。 */
function timelineRow(parent: HTMLElement, event: ChangeTimelineEvent): HTMLElement {
  const cells = timelineCells(event);
  const row = parent.createDiv({ cls: "sd-feed-row sd-timeline-row" });
  row.createSpan({
    cls: `sd-audit-badge${event.status === "stale" ? " is-stale" : ""}`,
    text: t(cells.actionKey),
  });
  row.createSpan({ cls: "sd-timeline-time", text: localStamp(event.time).slice(5) });
  row.createSpan({ cls: "sd-timeline-name", text: cells.name, attr: { title: cells.title } });
  return row;
}

function groupBadge(group: TimelineGroup): string {
  if (group.status === "approved") return t("已采纳");
  if (group.status === "rejected") return t("已驳回");
  if (group.status === "stale") return t("已失效");
  if (group.status === "held") return t("待审");
  return t("调用");
}

/** 事件标题按类型/结果重新翻译；纯函数层的 title 是审计导出用的中文口径。 */
function stepTitle(event: ChangeTimelineEvent): string {
  if (event.kind === "snapshot") return t("写入前快照");
  if (event.kind === "pending") {
    return event.status === "stale" ? t("待审写入（已失效）") : t("待审写入");
  }
  if (event.kind === "decision") {
    if (event.status === "approved") return t("已采纳待审写入");
    if (event.status === "rejected") return t("已驳回待审写入");
    if (event.status === "stale") return t("待审写入已失效");
    return event.decision === "kept" ? t("保留当前版本") : t("回退到写入前");
  }
  return event.title;
}

function groupTitle(group: TimelineGroup): string {
  const latest = [...group.events].reverse().find((event) => event.kind !== "snapshot");
  return latest ? stepTitle(latest) : group.title;
}
