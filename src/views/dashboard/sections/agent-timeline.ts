/** 工作日志与变更时间线：调用 → 挂起 → 审批 → 快照，可按 Agent/路径过滤。 */
import { buildChangeTimeline, type ChangeTimelineEvent } from "../../../features/change-timeline";
import { localStamp } from "../../../utils/dates";
import { t } from "../../../i18n";
import type { DashboardView } from "../../dashboard-view";

/** 数据快照恢复已挪至设置页备份分区（低频维护操作不占审核页），见 ui/settings-backup.ts。 */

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
  head.createDiv({ cls: "sd-card-sub", text: t("谁、何时、改了什么、哈希、审批决定与快照，按时间倒序。") });

  const filter = card.createDiv({ cls: "sd-timeline-filter" });
  const agentInput = filter.createEl("input", {
    attr: { type: "text", placeholder: t("按 Agent 过滤"), "aria-label": t("按 Agent 过滤") },
  });
  const pathInput = filter.createEl("input", {
    attr: { type: "text", placeholder: t("按路径过滤"), "aria-label": t("按路径过滤") },
  });
  const readsLabel = filter.createEl("label", { cls: "sd-timeline-reads" });
  const readsToggle = readsLabel.createEl("input", { attr: { type: "checkbox" } });
  readsLabel.appendText(t("包含只读调用"));
  const list = card.createDiv({ cls: "sd-feed-list" });
  const more = card.createEl("button", { cls: "sd-timeline-more", text: t("显示更多") });

  const PAGE = 20;
  let shown = PAGE;
  const paint = (): void => {
    list.empty();
    const events = buildChangeTimeline(view.plugin.store.data, {
      limit: shown,
      agent: agentInput.value.trim() || undefined,
      path: pathInput.value.trim() || undefined,
      includeReads: readsToggle.checked,
    });
    if (events.length === 0) {
      list.createDiv({ cls: "sd-empty", text: t("暂无审计记录。") });
      more.hide();
      return;
    }
    for (const event of events) timelineRow(list, event);
    const total = buildChangeTimeline(view.plugin.store.data, {
      includeReads: readsToggle.checked,
      agent: agentInput.value.trim() || undefined,
      path: pathInput.value.trim() || undefined,
      limit: 0,
    }).length;
    if (events.length < total) more.show(); else more.hide();
  };
  agentInput.oninput = () => { shown = PAGE; paint(); };
  pathInput.oninput = () => { shown = PAGE; paint(); };
  readsToggle.onchange = () => { shown = PAGE; paint(); };
  more.onclick = () => { shown += PAGE; paint(); };
  paint();
}

function timelineRow(parent: HTMLElement, event: ChangeTimelineEvent): HTMLElement {
  const row = parent.createDiv({ cls: "sd-feed-row sd-timeline-row" });
  row.createSpan({
    cls: `sd-audit-badge${event.status === "stale" ? " is-stale" : ""}`,
    text: timelineBadge(event),
  });
  const meta = row.createSpan({
    text: `${localStamp(event.time).slice(5)} · ${event.agent} · ${event.tool} · ${event.path || "—"}`,
  });
  meta.setAttribute(
    "title",
    `${event.title}${event.hash ? ` · sha256:${event.hash.slice(0, 12)}` : ""}${event.snapshotId ? ` · snapshot:${event.snapshotId}` : ""}`
  );
  return row;
}

function timelineBadge(event: ChangeTimelineEvent): string {
  if (event.kind === "decision") return event.decision === "kept" ? t("保留") : t("撤销");
  if (event.kind === "snapshot") return t("快照");
  if (event.kind === "pending") return event.status === "stale" ? t("已失效") : t("待审");
  return t("调用");
}
