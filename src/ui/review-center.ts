import type { DashboardView } from "../views/dashboard-view";
import { renderAgentChanges, renderChangeTimeline, renderDrafts, renderPendingWrites, renderUnregisteredSources } from "../views/dashboard/sections/agent";
import { Notice, TFile } from "obsidian";
import type { SedimentPlugin } from "../main";
import { t, tf } from "../i18n";
import { localStamp } from "../utils/dates";
import { reviewRisk, setKey } from "../agent/review-policy";
import { groupByKey, restoreSet, scanChanges } from "../features/change-sets";
import { readBackupResult } from "../features/audit";
import { computeDiffResult, DiffModal } from "./diff-modal";
import { confirmAction } from "./confirm-modal";

export class ReviewCenter {
  private tab = 0;
  private selected = "";
  private unified = false;
  private riskOnly = false;
  private checked = new Set<string>();
  private query = "";
  private busy = false;
  private refresh: () => void = () => {};
  private get app() { return this.plugin.app; }
  private report: string[] = [];

  constructor(private plugin: SedimentPlugin) {}

  reset() {
    this.tab = 0;
    this.riskOnly = false;
    this.checked.clear();
    this.report = [];
    this.query = "";
  }

  render(view: DashboardView, root: HTMLElement) {
    this.refresh = () => view.render();
    root.addClass("sd-review-center");
    if (this.tab === 5 && !this.plugin.store.data.pendingWrites.length) this.tab = 0;
    const data = this.plugin.store.data;
    const jump = (tab: number, risk = false) => {
      this.reset();
      this.tab = tab;
      this.riskOnly = risk;
      this.refresh();
    };
    const today = new Date().toDateString();
    const approvals = data.writeDecisions.filter(d => d.decision === "approved" && new Date(d.time).toDateString() === today);
    const metrics = root.createDiv({ cls: "sd-review-metrics" });
    const counters: [string, number, number, boolean?][] = [
      [t("待审写入"), data.pendingWrites.length, 0],
      [t("今日采纳"), approvals.length, 6],
      [t("风险与冲突"), data.pendingWrites.filter(item => reviewRisk(item) === "high").length, 0, true],
      [t("历史快照"), data.snapshots.length, 1],
    ];
    for (const [label, count, target, risk] of counters) {
      const stat = metrics.createEl("button", { cls: risk && count ? "is-risk" : "" });
      stat.createSpan({ text: label });
      stat.createEl("strong", { text: String(count) });
      stat.onclick = () => jump(target, risk);
    }
    const nav = root.createDiv({ cls: "sd-audit-actions sd-review-tabs" });
    const active = [0, 5].includes(this.tab) ? 0 : [3, 4, 6].includes(this.tab) ? 3 : 1;
    for (const [index, text] of [[0, t("待审队列")], [3, t("变更历史")], [1, t("版本恢复")]] as const) {
      nav.createEl("button", { text, cls: active === index ? "is-current" : "" }).onclick = () => jump(index);
    }
    if (active === 3) nav.createEl("button", { text: this.tab === 3 ? t("写入审查") : t("变更时间线") }).onclick = () => jump(this.tab === 3 ? 4 : 3);
    if (active === 1) nav.createEl("button", { text: this.tab === 1 ? t("检查后续修改") : t("历史版本") }).onclick = () => jump(this.tab === 1 ? 2 : 1);
    if (this.riskOnly) nav.createEl("button", { text: t("高风险") + " ×" }).onclick = () => jump(0);
    if (this.tab === 6) return this.decisions(root, approvals, t("今日采纳"));
    if (this.tab === 3) return renderChangeTimeline(view, root);
    if (this.tab === 4) {
      renderAgentChanges(view, root);
      renderDrafts(view, root);
      renderUnregisteredSources(view, root);
      return;
    }
    if (this.tab === 5) {
      nav.createEl("button", { text: t("返回变更集") }).onclick = () => { this.tab = 0; this.refresh(); };
      return renderPendingWrites(view, root);
    }
    if (this.tab === 0 && this.plugin.store.data.pendingWrites.length) {
      nav.createEl("button", { text: t("逐条审批") }).onclick = () => { this.tab = 5; this.refresh(); };
    }
    const search = root.createEl("input", { type: "search", placeholder: t("搜索 Agent、路径、日期或变更集") });
    search.value = this.query;
    search.hidden = this.tab === 2 || (this.tab === 0 && !this.plugin.store.data.pendingWrites.length && !this.query);
    const output = root.createDiv();
    const body = root.createDiv();
    const redraw = () => {
      output.empty();
      for (const text of this.report) output.createDiv({ text });
      body.empty();
      this.renderRows(body);
    };
    search.oninput = () => { this.query = search.value; redraw(); };
    redraw();
  }

  private decisions(root: HTMLElement, rows: SedimentPlugin["store"]["data"]["writeDecisions"], heading: string) {
      const list = root.createDiv({ cls: "sd-decisions" });
      list.createEl("h4", { text: heading });
      if (!rows.length) list.createDiv({ cls: "sd-empty", text: t("暂无匹配记录") });
      for (const row of rows) {
        const entry = list.createDiv({ cls: "sd-recent" });
        entry.createSpan({ cls: "sd-result is-" + row.decision, text: {
          approved: t("已采纳"), rejected: t("已驳回"), stale: t("已失效")
        }[row.decision] });
        const file = entry.createDiv();
        file.createEl("strong", { text: row.path.split("/").pop() || row.path });
        file.createDiv({ cls: "sd-file-path", text: row.path, attr: { title: row.path } });
        entry.createSpan({ text: row.agent });
        entry.createEl("time", { text: localStamp(row.time) });
      }
    }

  private action(el: HTMLElement, text: string, fn: () => Promise<void>) {
    const button = el.createEl("button", { text });
    button.onclick = async () => {
      if (this.busy) return;
      this.busy = true;
      button.disabled = true;
      try { await fn(); }
      catch (error) { new Notice(String(error)); }
      finally { button.disabled = false; this.busy = false; }
    };
  }

  private renderRows(root: HTMLElement) {
    const { pendingWrites, writeDecisions } = this.plugin.store.data;
    const api = this.plugin.agentApi;
    if (this.tab === 2) {
      root.createEl("p", { text: t("对比保留的最近审批结果，差异可能来自手动编辑、同步或其他程序。") });
      this.action(root, t("检查后续修改"), async () => {
        const changes = await scanChanges(this.plugin);
        this.report = changes.length ? changes : [t("未发现差异")];
        this.refresh();
      });
      return;
    }
    const matches = (s: string) => s.toLowerCase().includes(this.query.trim().toLowerCase());
    const pending = this.tab === 0 ? pendingWrites.filter(row => !this.riskOnly || reviewRisk(row) === "high") : [];
    const history = this.tab === 1 ? writeDecisions.filter(row => row.decision === "approved") : [];
    let shown = 0;
    const groups = groupByKey(pending, row => row.changeSetId ? setKey(row) : row.id)
      .filter(rows => rows.some(row => matches([row.agent, row.path, row.time, row.changeSetId, row.rationale].join(" "))));
    const items = groups.flat();
    if (items.length) {
      shown++;
      const desk = root.createDiv({ cls: "sd-desk" });
      const list = desk.createDiv({ cls: "sd-requests" });
      const pane = desk.createDiv({ cls: "sd-preview" });
      const current = items.find(row => row.id === this.selected) ?? items[0];
      const index = items.indexOf(current);
      const select = (i: number) => {
        this.selected = items[i].id;
        root.empty();
        this.renderRows(root);
        root.querySelector<HTMLButtonElement>(".sd-requests .is-selected button")?.focus();
      };
      const selected = () => items.filter(r => this.checked.has(r.id));
      const summary = list.createDiv({ cls: "sd-card-sub" });
      const update = () => summary.setText(tf("已选 {n} 项", { n: selected().length }));
      update();
      for (const group of groups) {
        if (group[0].changeSetId) {
          const label = list.createEl("label", { cls: "sd-group-check" });
          const all = label.createEl("input", { type: "checkbox" });
          all.checked = group.every(r => this.checked.has(r.id));
          all.indeterminate = !all.checked && group.some(r => this.checked.has(r.id));
          all.onchange = () => {
            for (const r of group) if (all.checked) this.checked.add(r.id); else this.checked.delete(r.id);
            select(items.indexOf(group[0]));
          };
          label.createSpan({ text: group[0].changeSetId });
        }
        for (const row of group) {
          const line = list.createDiv({ cls: row === current ? "is-selected" : "" });
          const box = line.createEl("input", { type: "checkbox", attr: { "aria-label": row.path } });
          box.checked = this.checked.has(row.id);
          box.onchange = () => {
            if (box.checked) this.checked.add(row.id); else this.checked.delete(row.id);
            if (row.changeSetId) select(index); else update();
          };
          const button = line.createEl("button", { attr: { title: row.path } });
          button.createEl("strong", { text: row.path.split("/").pop() });
          button.createEl("small", { text: row.agent + " · " + t({ low: "低风险", medium: "中风险", high: "高风险" }[reviewRisk(row)]) });
          button.onclick = () => select(items.indexOf(row));
          button.onkeydown = e => {
            if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
            e.preventDefault();
            select((items.indexOf(row) + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length);
          };
        }
      }
      pane.createEl("strong", { text: current.path });
      pane.createDiv({ cls: "sd-card-sub", text: [current.agent, current.tool, localStamp(current.time), current.changeSetId].filter(Boolean).join(" · ") });
      if (current.rationale) pane.createEl("p", { text: t("Agent 自述") + " · " + current.rationale });
      const tools = pane.createDiv({ cls: "sd-audit-actions" });
      tools.createEl("button", { text: this.unified ? t("左右对比") : t("统一差异") }).onclick = () => { this.unified = !this.unified; select(index); };
      tools.createEl("button", { text: t("完整预览") }).onclick = () =>
        new DiffModal(this.app, current.path, current.before, current.after, undefined, undefined, { keep: t("关闭") },
          undefined, { before: current.beforeTruncated, after: current.afterTruncated }).open();
      const diff = computeDiffResult(current.before, current.after);
      pane.createDiv({ cls: "sd-card-sub", text: tf("+{n} 行", {n: diff.addedCount}) + " / " + tf("-{n} 行", {n: diff.removedCount}) });
      if (current.transactionState === "applying" || current.transactionState === "failed") pane.createDiv({ cls: "sd-card-sub", text: t(current.transactionState === "applying" ? "正在提交审计事务" : "事务中断，需人工检查") });
      const grid = pane.createDiv({ cls: "sd-code" + (this.unified ? " is-unified" : "") });
      for (const l of diff.lines) {
        const line = grid.createDiv({ cls: "sd-line is-" + l.type });
        if (this.unified || l.type === "omit") line.createSpan({ text: (l.type === "add" ? "+ " : l.type === "remove" ? "− " : "  ") + (l.text ?? l.newLine ?? l.oldLine ?? "") });
        else {
          line.createSpan({ text: l.oldLine ?? "" });
          line.createSpan({ text: l.newLine ?? "" });
        }
      }
      if (diff.truncated || diff.degraded || current.afterTruncated || current.beforeTruncated || current.stale)
        pane.createDiv({ cls: "sd-card-sub", text: t("预览有限或已失效，请逐条检查。") });
      const actions = pane.createDiv({ cls: "sd-audit-actions sd-fixed-actions" });
      const versions = new Map(items.map(row => [row.id, [row.beforeHash, row.after]]));
      const decide = async (accept: boolean) => {
        const rows = selected().length ? selected() : [current];
        if (accept && (new Set(rows.map(r => r.path)).size !== rows.length || rows.some(r => r.stale || r.transactionState === "applying" || r.transactionState === "failed" || r.beforeTruncated || r.afterTruncated))) {
          new Notice(t("重复路径、失效或截断项请在「逐条审批」中处理。"));
          return;
        }
        const warning = rows.some(r => reviewRisk(r) === "high") ? t("高风险") + " · " : "";
        if (!await confirmAction(this.app, warning + tf(accept ? "逐项采纳 {n} 条写入？失败项保留待审。" : "驳回 {n} 项？", { n: rows.length }) + " " + rows.map(r => r.path).join("\n"), accept ? t("确认采纳") : t("驳回"), !accept)) return;
        if (rows.some(r => api.getPendingWrite(r.id) !== r || versions.get(r.id)?.[0] !== r.beforeHash || versions.get(r.id)?.[1] !== r.after)) throw new Error(t("预览已变化，请重新打开"));
        this.report = [];
        if (accept) {
          const result = await api.approvePendingBatch(rows.map(r => r.id).reverse());
          this.report = [tf("成功 {n} 项", { n: result.approved.length }), ...result.failed.map(f => f.error)];
        } else for (const r of rows) {
          try { await api.rejectPendingPersisted(r.id); } catch (error) { this.report.push(String(error)); }
        }
        this.checked.clear();
        this.refresh();
      };
      this.action(actions, t("驳回"), () => decide(false));
      this.action(actions, t("采纳写入"), () => decide(true));
      if (items.length > 1) actions.createEl("button", { text: t("下一条") }).onclick = () => select((index + 1) % items.length);
    }
    for (const rows of groupByKey(history, row => row.changeSetId ? setKey(row) : row.id)) {
      if (!rows.some(row => matches([row.agent, row.path, row.time, row.changeSetId, row.rationale].join(" ")))) continue;
      shown++;
      const card = root.createEl("details", { cls: "sd-card" });
      const first = rows[0];
      card.createEl("summary", { text: [localStamp(first.time), first.agent, first.changeSetId ?? first.path, tf("{n} 项", { n: rows.length })].join(" · ") });
      for (const row of rows) {
        card.createEl("p", { text: [row.path, localStamp(row.time), row.rationale].filter(Boolean).join(" · ") });
        if (row.snapshotId) this.action(card, t("查看历史版本"), async () => {
          const snapshot = readBackupResult(this.plugin, row.snapshotId!);
          if (!snapshot.ok) throw new Error(t("无可用快照或版本不连续"));
          const file = this.app.vault.getAbstractFileByPath(row.path);
          const now = file instanceof TFile ? await this.app.vault.read(file) : "";
          new DiffModal(this.app, row.path, snapshot.content, now, undefined, undefined,
            { leftTitle: t("历史版本"), rightTitle: t("当前内容"), keep: t("关闭") }).open();
        });
      }
      if (rows.some(row => row.snapshotId && row.beforeHash)) this.action(card, t("恢复修改前版本"), async () => {
        if (!await confirmAction(this.app, t("逐文件恢复到本组首次修改前。跳过新建、冲突及缺少快照的文件。"), t("恢复"), true)) return;
        this.report = await restoreSet(this.plugin, rows);
        this.refresh();
      });
    }
    if (!shown && !this.query && !this.riskOnly && this.tab === 0) {
      const empty = root.createDiv({ cls: "sd-card sd-review-empty" });
      empty.createEl("strong", { text: t("暂无待审写入") });
      empty.createEl("p", { text: t("新的写入提案会显示在这里。可在 Agent 管理中配置接入和审批规则。") });
      empty.createDiv({ cls: "sd-card-sub", text: t("审批策略") + " · " + {
        readonly: t("只读"), draft: t("仅新建"), confirm: t("确认后写入"), auto: t("自动执行")
      }[this.plugin.store.settings.agentWorkMode] });
      if (writeDecisions.length) this.decisions(root, writeDecisions.slice(0, 5), t("最近审批"));
    } else if (!shown) root.createEl("p", { text: t("暂无匹配记录") });
  }
}
