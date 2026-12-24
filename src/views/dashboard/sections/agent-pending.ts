/** 待审写入队列：同源批量采纳/驳回、单条预览与未登记来源登记。 */
import { Notice, TFile } from "obsidian";
import { reviewRisk, setKey } from "../../../agent/review-policy";
import { DiffModal } from "../../../ui/diff-modal";
import { confirmAction } from "../../../ui/confirm-modal";
import { localStamp } from "../../../utils/dates";
import { frontmatterOf, normalizeFolder } from "../../../utils/vault";
import { t, tf } from "../../../i18n";
import { pendingPage } from "../review-queue";
import { readBackupResult, restoreBackup } from "../../../features/audit";
import type { DashboardView } from "../../dashboard-view";
import { auditEmptyCard, combinedWriteResult, rejectConfirmMessage } from "./agent-common";

/** 批量采纳失败项，渲染时提供「重试失败项」入口。 */
const failedBatch = new WeakMap<DashboardView, string[]>();
const activeBatches = new WeakSet<DashboardView>();

/** 批量采纳同源待审写入：按时间升序依次采纳，同源 patch 的基线会自动 rebase。 */
async function approvePendingBatch(view: DashboardView, ids: string[]): Promise<void> {
  if (activeBatches.has(view)) return;
  activeBatches.add(view);
  try {
    const result = await view.plugin.agentApi.approvePendingBatch(ids);
    if (result.failed.length === 0) failedBatch.delete(view);
    else failedBatch.set(view, result.failed.map((item) => item.id));
    new Notice(result.failed.length === 0
      ? t("同源待审写入已全部采纳")
      : tf("批量采纳完成：{ok} 条成功，{fail} 条失败（锚点已变化，需驳回重发）", {
          ok: result.approved.length,
          fail: result.failed.length,
        }));
  } catch (error) {
    new Notice(error instanceof Error ? error.message : String(error));
  } finally { activeBatches.delete(view); }
  view.render();
}

/** 同源组默认展开，用户收起后按视图实例记忆。 */
const sourceCollapsed = new WeakMap<DashboardView, Set<string>>();

/** 批量驳回同源待审写入：逐条驳回，审计时间线各留一条决定。 */
async function rejectPendingBatch(view: DashboardView, ids: string[]): Promise<void> {
  try {
    let ok = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        // 批量期间静默：N 条驳回只渲染一次、只弹一次提示。
        await rejectPendingWrite(view, id, true);
        ok += 1;
      } catch {
        // 某条已被处理（采纳/驳回）则跳过，其余继续。
        failed += 1;
      }
    }
    new Notice(
      failed > 0
        ? tf("已驳回 {n} 条，{failed} 条未能驳回（可能已被处理）", { n: ok, failed })
        : tf("已驳回 {n} 条同源待审写入", { n: ok })
    );
  } catch (error) {
    new Notice(error instanceof Error ? error.message : String(error));
  }
  view.render();
}

/** 驳回前统一确认：单条与同源批量都走这里，避免一击丢弃待审写入。 */
async function confirmReject(view: DashboardView, ids: string[], path?: string): Promise<void> {
  const ok = await confirmAction(view.plugin.app, rejectConfirmMessage(ids.length, path), t("驳回"));
  if (!ok) return;
  if (ids.length === 1) await rejectPendingWrite(view, ids[0]);
  else await rejectPendingBatch(view, ids);
}

/** confirm 档挂起的 Agent 写入：预览走 DiffModal，采纳才真正落盘。 */
export function renderPendingWrites(view: DashboardView, root: HTMLElement): void {
  const pending = view.plugin.store.data.pendingWrites ?? [];
  // 同源分组：同 path + 同 beforeHash 的多条 patch 本就打算依次应用，
  // 采纳一条后其余会自动 rebase，不会互相失效；提供一次批量入口。
  const sourceGroups = new Map<string, string[]>();
  for (const item of pending) {
    // expectAbsent 项要求目标不存在，采纳首条后其余同源项会因文件已存在而复验失败，
    // 不能与普通写入组成同源批量；保留为独立待审项逐条处理。
    if (item.stale || item.expectAbsent || item.transactionState === "applying" || item.transactionState === "failed") continue;
    const key = JSON.stringify([setKey(item), item.path, item.beforeHash]);
    const ids = sourceGroups.get(key) ?? [];
    ids.push(item.id); // pending 按最新在前，popup 里按 time 升序采纳
    sourceGroups.set(key, ids);
  }
  const batchFor = (item: (typeof pending)[number]): string[] | null => {
    const ids = sourceGroups.get(JSON.stringify([setKey(item), item.path, item.beforeHash])) ?? [];
    return ids.length >= 2 ? [...ids].reverse() : null;
  };
  if (pending.length === 0) {
    auditEmptyCard(root, t("待审写入"), t("暂无待审写入；「确认后写入」档下的写操作会挂起在这里。"));
    return;
  }
  // 标题始终显示总数；默认只铺 20 条，剩余通过「再显示」按 20 递增，避免静默截断。
  const page = pendingPage(pending.length, view.pendingShown);
  view.pendingShown = page.visible;
  const card = root.createDiv({ cls: "sd-card" });
  card.createDiv({ cls: "sd-card-title", text: tf("待审写入 · {n}", { n: pending.length }) });
  card.createDiv({ cls: "sd-card-sub", text: t("「确认后写入」档下，Agent 的写操作挂起在这里，采纳后才真正落盘；驳回则丢弃。") });
  card.createDiv({ cls: "sd-card-sub", text: t("文件若在挂起后被修改，采纳会因版本冲突失败；可驳回后让 Agent 重发。") });
  card.createDiv({ cls: "sd-card-sub", text: t("失效项（目标被删除/移动）只能驳回，让 Agent 重发。") });
  const retryIds = (failedBatch.get(view) ?? []).filter((id) => pending.some((item) => item.id === id && !item.stale));
  if (retryIds.length > 0) {
    card.createEl("button", {
      cls: "sd-retry-batch",
      text: tf("重试失败项（{n}）", { n: retryIds.length }),
    }).onclick = () => void approvePendingBatch(view, retryIds);
  }
  const list = card.createDiv({ cls: "sd-feed-list" });
  const collapsed = sourceCollapsed.get(view) ?? new Set<string>();
  // 同源组只渲染一次组头：组头带折叠、合并预览、全部采纳；展开后才列子项。
  const renderedGroups = new Set<string>();

  /** 文档行：只显示文档路径 + 批量操作，下面再挂各条变更。 */
  const renderDocRow = (item: (typeof pending)[number], groupIds: string[], combined: string): void => {
    const key = JSON.stringify([setKey(item), item.path, item.beforeHash]);
    const row = list.createDiv({ cls: "sd-feed-row sd-feed-row-audit sd-feed-row-doc" });
    row.createSpan({ text: item.path, attr: { title: item.path } });
    const actions = row.createDiv({ cls: "sd-audit-actions" });
    actions.createSpan({ cls: "sd-audit-badge", text: tf("文档 · {n} 条变更", { n: groupIds.length }) });
    const isCollapsed = collapsed.has(key);
    actions.createEl("button", {
      text: isCollapsed ? tf("展开 {n} 条同源写入", { n: groupIds.length }) : t("收起同源写入"),
    }).onclick = () => {
      if (isCollapsed) collapsed.delete(key);
      else collapsed.add(key);
      sourceCollapsed.set(view, collapsed);
      view.render();
    };
    actions.createEl("button", { cls: "mod-cta", text: tf("批量预览并审批({n})", { n: groupIds.length }) }).onclick = () => {
      new DiffModal(
        view.plugin.app,
        `${item.path} · ${tf("合并预览：{n} 条同源写入依次采纳后的结果", { n: groupIds.length })}`,
        item.before,
        combined ?? item.after,
        () => confirmReject(view, groupIds, item.path),
        async () => {
          if (combinedWriteResult(view.plugin.store.data.pendingWrites, groupIds) !== combined) throw new Error(t("预览已变化，请重新打开"));
          if (groupIds.some(id => pending.some(p => p.id === id && reviewRisk(p) === "high")) &&
            !await confirmAction(view.plugin.app, t("高风险") + " · " + item.path, t("全部采纳"))) return;
          await approvePendingBatch(view, groupIds);
        },
        {
          restore: t("全部驳回"),
          keep: t("全部采纳"),
          leftTitle: t("当前内容（未采纳）"),
          rightTitle: t("全部采纳后内容"),
        },
        {
          agent: item.agent,
          tool: item.tool,
          time: localStamp(item.time),
          hash: item.beforeHash,
        },
        // 合并文本由各成员预览拼出：任一成员超限，右侧「全部采纳后内容」就不是全文，必须明示并二次确认。
        {
          before: item.beforeTruncated,
          after: groupIds.some((id) => pending.find((p) => p.id === id)?.afterTruncated),
        }
      ).open();
    };
  };

  /** 变更行：显示一条 patch 的时间/agent/类型 + 单条操作；独立项用非子行样式。 */
  const renderChangeRow = (item: (typeof pending)[number], child = true): void => {
    const row = list.createDiv({
      cls: child ? "sd-feed-row sd-feed-row-audit sd-feed-row-child" : "sd-feed-row sd-feed-row-audit",
    });
    row.createSpan({
      text: `${child ? "└ " : ""}${localStamp(item.time).slice(5)} · ${item.agent} · ${item.path}`,
      attr: { title: item.path },
    });
    const actions = row.createDiv({ cls: "sd-audit-actions" });
    actions.createSpan({
      cls: "sd-audit-badge",
      text: child && item.source === "bridge"
        ? `${pendingToolLabel(item.tool)} · ${t("文件桥")}`
        : pendingToolLabel(item.tool),
    });
    actions.createSpan({ cls: "sd-audit-badge", text: t({ low: "低风险", medium: "中风险", high: "高风险" }[reviewRisk(item)]) });
    if (item.changeSetId) row.createSpan({ text: item.changeSetId });
    if (item.rationale) row.createSpan({ text: t("Agent 自述") + " · " + item.rationale });
    if (item.transactionState === "applying") {
      actions.createSpan({ cls: "sd-audit-badge", text: t("正在提交审计事务") });
      return;
    }
    if (item.transactionState === "failed") {
      actions.createSpan({ cls: "sd-audit-badge is-stale", text: t("事务中断，需人工检查") });
      actions.createEl("button", { text: t("驳回") }).onclick = () => confirmReject(view, [item.id], item.path);
      return;
    }
    if (item.stale) {
      actions.createSpan({ cls: "sd-audit-badge is-stale", text: t("目标已删除/移动") });
      actions.createEl("button", { text: t("重新检查") }).onclick = () => {
        void view.plugin.store.revalidatePendingStale(item.id).then((ok) => {
          new Notice(t(ok ? "目标仍在且内容未变，已恢复待审" : "目标仍不可用，无法恢复"));
          view.render();
        });
      };
      actions.createEl("button", { cls: "mod-cta", text: t("驳回") }).onclick = () =>
        confirmReject(view, [item.id], item.path);
      return;
    }
    actions.createEl("button", { cls: "mod-cta", text: t("预览并审批") }).onclick = () => {
      const { beforeHash, after } = item;
      new DiffModal(
        view.plugin.app,
        `${item.path} · ${t("待审写入")}`,
        item.before,
        item.after,
        () => confirmReject(view, [item.id], item.path),
        async () => {
          if (!view.plugin.store.data.pendingWrites.some(current => current.id === item.id && !current.stale && current.beforeHash === beforeHash && current.after === after)) throw new Error(t("预览已变化，请重新打开"));
          if (reviewRisk(item) === "high" && !item.afterTruncated &&
            !await confirmAction(view.plugin.app, t("高风险") + " · " + item.path, t("采纳写入"))) return;
          await approvePendingWrite(view, item.id);
        },
        {
          restore: t("驳回丢弃"),
          keep: t("采纳写入"),
          leftTitle: t("当前内容（未采纳）"),
          rightTitle: t("采纳后内容（未落盘）"),
        },
        {
          agent: item.agent,
          tool: item.tool,
          time: localStamp(item.time),
          hash: item.beforeHash,
        },
        // 超 256KB 的待审写入：弹窗明示只预览了前 256KB，采纳前再确认一次，避免把没看过的内容落盘。
        { before: item.beforeTruncated, after: item.afterTruncated }
      ).open();
    };
    actions.createEl("button", { text: t("驳回") }).onclick = () => confirmReject(view, [item.id], item.path);
  };

  const visibleIds = new Set(pending.slice(0, page.visible).map((item) => item.id));
  for (const item of pending.slice(0, page.visible)) {
    const groupKey = JSON.stringify([setKey(item), item.path, item.beforeHash]);
    const ids = sourceGroups.get(groupKey) ?? [];
    const allGroupIds = ids.length >= 2 ? batchFor(item) ?? ids : ids;
    // 组头操作只覆盖当前分页可见成员，避免操作未显示条目或下一页重复渲染组头。
    const groupIds = allGroupIds.filter((id) => visibleIds.has(id));
    // 只有能可靠算出「全部采纳后内容」才提供批量入口；否则退回逐条预览，避免合并预览显示成单条差异。
    const combined = groupIds.length >= 2 ? combinedWriteResult(pending, groupIds) : null;
    if (groupIds.length >= 2 && combined !== null) {
      // 同源组：文档行只渲染一次，下面挂全部变更（含这条）。
      if (renderedGroups.has(groupKey)) continue;
      renderedGroups.add(groupKey);
      renderDocRow(item, groupIds, combined);
      if (!collapsed.has(groupKey)) {
        for (const id of ids) {
          if (!visibleIds.has(id)) continue; // 同源组也不能越过当前分页
          const child = pending.find((p) => p.id === id);
          if (child) renderChangeRow(child);
        }
      }
      continue;
    }
    // 独立待审项（无同源组）：仍按单条变更行展示，失效项用非子行样式。
    renderChangeRow(item, !item.stale);
  }
  if (page.remaining > 0) {
    const more = card.createEl("button", {
      cls: "sd-task-more",
      text: tf("再显示 {n} 条", { n: Math.min(20, page.remaining) }),
    });
    more.onclick = () => {
      view.pendingShown = page.nextShown;
      view.render();
    };
  }
}

const PENDING_TOOL_LABELS: Record<string, string> = {
  write_note: "新建/覆盖",
  patch_note: "局部修改",
  frontmatter: "属性",
  add_knowledge: "沉淀",
  add_memo: "速记",
  record_work_log: "工作日志",
  complete_task: "勾选待办",
  snapshot_tasks: "遗留待办快照",
  delegate_task: "转交待办",
};

function pendingToolLabel(tool: string): string {
  const zh = PENDING_TOOL_LABELS[tool];
  return zh ? t(zh) : tool;
}

/**
 * 采纳单条待审写入：落盘后直接给出回退动作。
 * 刚采纳就后悔时，回退入口不该藏在默认折叠的「变更历史」里；
 * 本次采纳建了快照就带「回退」按钮，没建快照就明说无法直接回退（不给必然失败的按钮）。
 */
export async function approvePendingWrite(view: DashboardView, id: string): Promise<void> {
  try {
    const result = await view.plugin.agentApi.approvePendingWrite(id);
    const decisions = view.plugin.store.data.writeDecisions ?? [];
    const decision = decisions.find(
      (item) => item.pendingId === id && item.decision === "approved" && Boolean(item.snapshotId)
    );
    const path = decision?.path ?? result.path;
    const file = path ? view.plugin.app.vault.getAbstractFileByPath(path) : null;
    const snapshotId = decision?.snapshotId;
    // 快照必须真的读得到才给按钮：被保留策略清理掉的快照点了只会报错。
    const revertable =
      Boolean(snapshotId) && file instanceof TFile && readBackupResult(view.plugin, snapshotId as string).ok;
    const fragment = createFragment((el) => {
      el.createSpan({ text: t("已采纳，写入已落盘") });
      if (!revertable) {
        el.createSpan({ text: ` ${t("本次未建快照，无法直接回退")}` });
        return;
      }
      const target = file;
      const name = snapshotId as string;
      el.createEl("button", { text: t("回退") }).onclick = () => {
        void (async () => {
          try {
            await restoreBackup(view.plugin, target, name, { tool: "restore_backup", agent: "user", expectedHash: decision?.afterHash, snapshotHash: decision?.beforeHash });
            new Notice(t("已回退到写入前的版本"));
          } catch (error) {
            new Notice(`${t("回退失败")}: ${error instanceof Error ? error.message : String(error)}`);
          }
          view.render();
        })();
      };
    });
    new Notice(fragment);
    view.render();
  } catch (error) {
    // 失败向上抛：DiffModal 保持打开并提示，用户不会误以为已落盘。
    view.render();
    throw error;
  }
}

async function rejectPendingWrite(view: DashboardView, id: string, silent = false): Promise<void> {
  try {
    await view.plugin.agentApi.rejectPendingPersisted(id);
    if (!silent) new Notice(t("已驳回，未写入任何内容"));
  } catch (error) {
    if (!silent) new Notice(error instanceof Error ? error.message : String(error));
  }
  if (!silent) view.render();
}

/** 来源未登记：知识目录内没有 source 属性的笔记（绕过 MCP 直写/手动新建的中性呈现）。 */
export function renderUnregisteredSources(view: DashboardView, root: HTMLElement): void {
  const plugin = view.plugin;
  // 空目录会被扫描器当成「整个库」，清空设置时会把全库笔记列成未登记，故直接不渲染。
  const knowledgeFolder = normalizeFolder(plugin.store.settings.knowledgeFolder);
  if (!knowledgeFolder) return;
  const state = view.agentScan();
  if (state.unregistered === 0) return;
  const card = root.createDiv({ cls: "sd-card" });
  card.createDiv({ cls: "sd-card-title", text: tf("来源未登记 · {n}", { n: state.unregistered }) });
  card.createDiv({
    cls: "sd-card-sub",
    text: t("这些知识笔记没有 source 属性（可能来自绕过 MCP 的直写或手动新建）。标记为人工后计入人工来源；不改动正文。"),
  });
  const list = card.createDiv({ cls: "sd-feed-list" });
  for (const path of state.unregisteredPaths) {
    const row = list.createDiv({ cls: "sd-feed-row sd-feed-row-audit" });
    const open = row.createEl("button", { cls: "sd-knowledge-open", text: path });
    open.onclick = () => void plugin.app.workspace.openLinkText(path, "", false);
    const actions = row.createDiv({ cls: "sd-audit-actions" });
    actions.createEl("button", { text: t("标记为人工") }).onclick = () => void markHumanSource(view, path);
  }
}

/** 用户亲自触发的登记动作：与草稿采纳同款 bypass 先例，仍过访问门禁。 */
async function markHumanSource(view: DashboardView, path: string): Promise<void> {
  // 防御：界面只在未登记时给出按钮，但若元数据已变化，绝不覆盖已有来源值。
  const file = view.plugin.app.vault.getAbstractFileByPath(path);
  const cache = file instanceof TFile ? view.plugin.app.metadataCache.getFileCache(file) : null;
  const existing = frontmatterOf(cache)?.source;
  const existingSource = typeof existing === "string" ? existing.trim() : "";
  if (existingSource && existingSource !== "human") {
    new Notice(t("该笔记已有来源信息，未覆盖"));
    return;
  }
  try {
    await view.plugin.agentApi.updateFrontmatter(path, { source: "human" }, undefined, true);
    new Notice(t("已标记为人工来源"));
  } catch (error) {
    new Notice(error instanceof Error ? error.message : String(error));
  }
  view.render();
}
