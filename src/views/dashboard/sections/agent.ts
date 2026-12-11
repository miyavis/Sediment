/** 智能体工坊页签：纯审核队列（草稿 + 待审写入 + 变更审查 + 数据恢复 + Agent 待办）。
 *  工作日志与连接状态已挪至今日页；页脚由 dashboard-view.render() 统一渲染。 */
import { Notice, TFile } from "obsidian";
import { DiffModal } from "../../../ui/diff-modal";
import { confirmAction } from "../../../ui/confirm-modal";
import { listBackupsMap, readBackupResult, restoreBackup } from "../../../features/audit";
import { summarizeAgentUsage } from "../../../data/agent-usage";
import { reviewKeyOf } from "../../../features/review-keys";
import { localStamp } from "../../../utils/dates";
import { t, tf } from "../../../i18n";
import { pendingChangeRows, reviewedChangeRows, toolDisplayName } from "../review-queue";
import { isAgentTodoMemo } from "../../../features/memo";
import { shouldShowOnboarding } from "../onboarding";
import type { DashboardView } from "../../dashboard-view";
import { renderOnboarding } from "./today";
import { agentLabel, agentEmptyHint, auditEmptyCard, resolveChangeSnapshot } from "./agent-common";
import { renderDrafts } from "./agent-drafts";
import { renderPendingWrites, renderUnregisteredSources } from "./agent-pending";
import { renderChangeTimeline } from "./agent-timeline";

export { agentLabel, combinedWriteResult, rejectConfirmMessage } from "./agent-common";
export { listDraftFiles, mergeDraft, renderDrafts } from "./agent-drafts";
export { renderPendingWrites, renderUnregisteredSources } from "./agent-pending";
export { renderChangeTimeline, renderWorkLogs } from "./agent-timeline";

export function renderAgentHub(view: DashboardView, root: HTMLElement): void {
  const body = root.createDiv({ cls: "sd-body" });
  const data = view.plugin.store.data;
  // 首跑引导在审核页同样可见：默认页签是审核，接入三步（API/客户端/规则）在这里完成。
  if (shouldShowOnboarding(data, view.plugin.store.settings.onboardingDismissed)) {
    renderOnboarding(view, body);
  }
  const drafts = view.agentScan().drafts.length;
  const pending = data.pendingWrites?.length ?? 0;
  const changes = pendingChangeRows(
    data.toolCalls,
    data.reviewedChanges,
    (path) => view.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile
  ).length;
  const tasks = (data.memos ?? []).filter(isAgentTodoMemo).length;

  // 紧凑状态条始终显示：作为审计队列总览，避免 0→1 项时的高度跳动。
  const strip = body.createDiv({ cls: "sd-audit-strip sd-audit-strip-workshop" });
  strip.createSpan({ cls: "sd-audit-strip-title", text: t("审核队列") });
  strip.createSpan({
    text: `${t("沉淀草稿")} ${drafts} · ${tf("待审写入 · {n}", { n: pending })} · ${t("变更记录")} ${changes} · ${t("Agent 待办")} ${tasks}`,
  });
  strip.createSpan({
    cls: "sd-audit-strip-open",
    text: drafts + pending + changes + tasks === 0
      ? agentEmptyHint(view.plugin.store.settings.agentWorkMode)
      : t("在下方卡片中逐条审查"),
  });

  // 有待办的队列排在前面，空卡统一沉底；同组内保持固定顺序，避免状态条与卡片数量漂移。
  const cards: Array<{ count: number; render: () => void }> = [
    { count: drafts, render: () => renderDrafts(view, body) },
    { count: pending, render: () => renderPendingWrites(view, body) },
    { count: changes, render: () => renderAgentChanges(view, body) },
    // 待办卡较短，放在长列表之前，避免被时间线顶到屏幕外。
    { count: tasks, render: () => view.renderTasksCard(body, true) },
  ];
  const ordered = [
    ...cards.filter((card) => card.count > 0),
    ...cards.filter((card) => card.count === 0),
  ];
  for (const card of ordered) card.render();
  renderUnregisteredSources(view, body);
  renderAgentStatus(view, body);
  renderChangeTimeline(view, body);
}

/** 历史卡是否展开，按视图实例记忆，避免每次 render 收回。 */
const historyExpanded = new WeakMap<DashboardView, boolean>();

export function renderAgentChanges(view: DashboardView, root: HTMLElement): void {
  const exists = (path: string): boolean => view.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile;
  const calls = view.plugin.store.data.toolCalls;
  const reviewedMap = view.plugin.store.data.reviewedChanges;
  const pendingRows = pendingChangeRows(calls, reviewedMap, exists);
  const historyRows = reviewedChangeRows(calls, reviewedMap, exists);

  if (pendingRows.length === 0) {
    auditEmptyCard(root, t("变更记录"), t("暂无待确认的变更；Agent 的写入记录会出现在这里。"));
  } else {
    const card = root.createDiv({ cls: "sd-card" });
    card.createDiv({ cls: "sd-card-title", text: t("变更记录") });
    card.createDiv({ cls: "sd-card-sub", text: t("Agent 的写入记录在此等待审查；已审查的写入移到下方「变更历史」。") });
    renderChangeRows(view, card.createDiv({ cls: "sd-feed-list" }), pendingRows);
  }

  if (historyRows.length === 0) return;
  const expanded = historyExpanded.get(view) ?? false;
  const card = root.createDiv({ cls: "sd-card" });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: tf("变更历史 · {n}", { n: historyRows.length }) });
  head.createDiv({ cls: "sd-card-sub", text: t("已审查的写入在此回看差异或回退，不计入待审。") });
  const toggle = head.createEl("button", {
    text: expanded ? t("收起历史") : tf("展开历史({n})", { n: historyRows.length }),
  });
  toggle.onclick = () => {
    historyExpanded.set(view, !expanded);
    view.render();
  };
  if (expanded) {
    renderChangeRows(view, card.createDiv({ cls: "sd-feed-list" }), historyRows);
  }
}

/** 渲染一组变更行（待审或已审查共用）。 */
export function renderChangeRows(
  view: DashboardView,
  list: HTMLElement,
  rows: Array<{ call: (typeof view.plugin.store.data.toolCalls)[number]; missing: boolean; reviewed?: boolean }>
): void {
  const backupsByPath = listBackupsMap(
    view.plugin,
    rows.filter((row) => !row.missing).map((row) => row.call.path)
  );
  const decisions = view.plugin.store.data.writeDecisions ?? [];
  const snapshotEnabled = view.plugin.store.settings.enableAuditSnapshot !== false;
  for (const { call, missing, reviewed } of rows) {
    const row = list.createDiv({ cls: "sd-feed-row sd-feed-row-audit" });
    row.createSpan({ text: `${localStamp(call.time).slice(5)} · ${toolDisplayName(call.tool)}`, attr: { title: call.path } });
    const actions = row.createDiv({ cls: "sd-audit-actions" });
    if (reviewed) {
      actions.createSpan({
        cls: "sd-audit-badge is-done",
        text: t("已审查"),
        attr: { title: t("审批已完成，无需操作；这里只作变更记录，差异/回退可事后回溯") },
      });
    }
    if (missing) {
      // 目标已删除/移动：保留一行让用户能手动了结，避免徽章计数与列表可见行漂移。
      if (!reviewed) actions.createSpan({ cls: "sd-audit-badge is-stale", text: t("目标已删除/移动") });
      actions.createSpan({ text: call.path.split("/").pop() ?? call.path, attr: { title: call.path } });
      if (!reviewed) {
        actions.createEl("button", { text: t("标记已审查") }).onclick = () => {
          view.plugin.store.reviewChange(reviewKeyOf(call), "kept");
          new Notice(t("已标记为已审查"));
          view.render();
        };
      }
      continue;
    }
    const file = view.plugin.app.vault.getAbstractFileByPath(call.path);
    if (!(file instanceof TFile)) continue;
    const backups = backupsByPath.get(call.path) ?? [];
    const type = toolDisplayName(call.tool);
    actions.createSpan({ cls: "sd-audit-badge", text: type });
    const open = actions.createEl("button", { text: file.basename, cls: "sd-audit-open" });
    open.onclick = () => void view.plugin.app.workspace.openLinkText(call.path, "", false);
    // 关闭「修改前存快照」时回退必然失败（backupNote 返回空串、restoreBackup 直接抛错），
    // 这时不给按钮，只说明原因，避免用户点一个注定报错的入口。
    if (!snapshotEnabled) {
      actions.createSpan({ cls: "sd-audit-badge is-stale", text: t("已关闭修改前存快照，回退不可用") });
      if (!reviewed) {
        actions.createEl("button", { text: t("标记已审查") }).onclick = () => {
          view.plugin.store.reviewChange(reviewKeyOf(call), "kept");
          new Notice(t("已标记为已审查"));
          view.render();
        };
      }
      continue;
    }
    const resolved = resolveChangeSnapshot(call, decisions, backups);
    if (resolved) {
      const fallbackTitle = resolved.own ? undefined : t("该路径最近一次快照");
      const revertNotice = resolved.own ? t("已回退到写入前的版本") : t("已回退到该路径最近一次快照");
      actions.createEl("button", {
        text: tf("差异({n})", { n: resolved.count }),
        ...(fallbackTitle ? { attr: { title: fallbackTitle } } : {}),
      }).onclick = () => {
        const snapshot = readBackupResult(view.plugin, resolved.name);
        if (!snapshot.ok) {
          new Notice(
            snapshot.reason === "missing"
              ? t("快照已被保留策略清理，无法对比；可直接查看当前版本")
              : t("快照读取失败，无法对比")
          );
          return;
        }
        void view.plugin.app.vault.read(file).then((current) => {
          new DiffModal(
            view.plugin.app,
            `${file.basename} · ${t("差异")}`,
            snapshot.content,
            current,
            async () => {
              await restoreBackup(view.plugin, file, resolved.name, {
                tool: "restore_backup",
                agent: "user",
              });
              view.plugin.store.reviewChange(reviewKeyOf(call), "reverted");
              new Notice(revertNotice);
              view.render();
            },
            () => {
              view.plugin.store.reviewChange(reviewKeyOf(call), "kept");
              new Notice(t("已标记为保留当前版本，本次变更不再待审"));
              view.render();
            },
            undefined,
            {
              agent: call.agent,
              tool: call.tool,
              time: localStamp(call.time),
              snapshotId: resolved.name,
            }
          ).open();
        }).catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
      };
      actions.createEl("button", {
        text: t("回退"),
        ...(fallbackTitle ? { attr: { title: fallbackTitle } } : {}),
      }).onclick = () => {
        void (async () => {
          const ok = await confirmAction(
            view.plugin.app,
            t("确认回退到这个快照？当前笔记内容会被替换。")
          );
          if (!ok) return;
          try {
            await restoreBackup(view.plugin, file, resolved.name, {
              tool: "restore_backup",
              agent: "user",
            });
            view.plugin.store.reviewChange(reviewKeyOf(call), "reverted");
            new Notice(revertNotice);
            view.render();
          } catch (error) {
            new Notice(`${t("回退失败")}: ${error instanceof Error ? error.message : String(error)}`);
          }
        })();
      };
    } else if (!reviewed) {
      // 新建类写入没有旧快照可对比，但仍需结案入口，否则徽章只增不减。
      actions.createEl("button", { text: t("标记已审查") }).onclick = () => {
        view.plugin.store.reviewChange(reviewKeyOf(call), "kept");
        new Notice(t("已标记为已审查"));
        view.render();
      };
    }
  }
}


/** 只重绘状态卡本体，供看板定时刷新（不触碰滚动位置与其它卡片）。 */
export function paintAgentStatus(view: DashboardView, card: HTMLElement): void {
  card.empty();
  card.createDiv({ cls: "sd-card-title", text: t("连接与调用状态") });
  const settings = view.plugin.store.settings;
  const now = Date.now();
  const usage = view.plugin.store.data.agentUsage ?? {};
  const agents = summarizeAgentUsage(usage, now);
  const total = agents.reduce((sum, agent) => sum + agent.total, 0);
  const last24h = agents.reduce((sum, agent) => sum + agent.last24h, 0);
  const last7d = agents.reduce((sum, agent) => sum + agent.last7d, 0);

  const grid = card.createDiv({ cls: "sd-status-grid" });
  const item = (label: string, value: string): void => {
    const box = grid.createDiv({ cls: "sd-status-item" });
    box.createDiv({ cls: "sd-mini-label", text: label });
    box.createDiv({ cls: "sd-mini-value", text: value });
  };
  item(t("本地 API"), settings.agentServerEnabled ? `${t("在线")} · ${settings.agentServerPort}` : t("未启用"));
  item(t("累计调用"), String(total));
  item(t("近 24 小时"), String(last24h));
  item(t("近 7 天"), String(last7d));

  card.createDiv({ cls: "sd-card-sub sd-agent-section-label", text: t("客户端") });
  if (agents.length === 0) {
    card.createDiv({ cls: "sd-empty", text: t("尚无 Agent 调用。客户端首次调用后会显示在这里。") });
    return;
  }
  const list = card.createDiv({ cls: "sd-agent-rows" });
  for (const agent of agents) {
    const row = list.createDiv({ cls: "sd-agent-row" });
    if (agent.active) row.addClass("is-live");
    const head = row.createDiv({ cls: "sd-agent-head" });
    head.createSpan({ cls: "sd-agent-name", text: agentLabel(agent.agent) });
    if (agent.active) head.createSpan({ cls: "sd-agent-live", text: t("5 分钟内调用过") });
    head.createSpan({
      cls: "sd-agent-window",
      text: `${t("近 24 小时")} ${agent.last24h} · ${t("近 7 天")} ${agent.last7d} · ${tf("{n} 次", { n: agent.total })}`,
    });
    if (agent.lastAt) {
      row.createDiv({
        cls: "sd-agent-last",
        text: `${t("最近调用")}：${localStamp(agent.lastAt)}${agent.lastTool ? ` · ${agent.lastTool}` : ""}`,
      });
    }
  }
}

export function renderAgentStatus(view: DashboardView, root: HTMLElement): void {
  const card = root.createDiv({ cls: "sd-card sd-agent-status-card" });
  paintAgentStatus(view, card);
}
