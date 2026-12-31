import { Notice } from "obsidian";
import { linkedKnowledgeTasks } from "../../../features/knowledge-task-links";
import { openKnowledge } from "../../../features/knowledge-tree";
import { dailyNotePath, parseKey } from "../../../utils/dates";
import { enabled } from "../../../modules";
import { t } from "../../../i18n";
import { taskStateLabel } from "./task-board-actions";
import type { DashboardView } from "../../dashboard-view";

export function renderKnowledgeTasks(view: DashboardView, parent: HTMLElement, path: string): void {
  const { plugin } = view;
  if (!enabled(plugin.store.settings, "agentTasks")) return;
  const api = plugin.agentApi;
  if (!api.isReadablePath(path)) return;
  const details = parent.createEl("details");
  details.createEl("summary", { text: t("验证与关联任务") });
  const body = details.createDiv();
  let generation = 0;
  const draw = async (): Promise<void> => {
    const pass = ++generation;
    body.empty();
    if (!details.open || !api.isReadablePath(path)) return;
    const checks = await plugin.tasks.knowledgeChecks(path);
    if (pass !== generation || !details.open || !api.isReadablePath(path)) return;
    const data = plugin.store.data;
    const links = linkedKnowledgeTasks(path, data.memos, data.agentTasks,
      memo => api.isReadableMemo(memo) && api.isReadablePath(memo.vaultPath ?? dailyNotePath(plugin.store.settings, parseKey(memo.date))),
      ref => api.isReadablePath(ref));
    for (const item of links) {
      const row = body.createDiv({ cls: "sd-task-meta" });
      row.createSpan({ text: item.text + " · " + taskStateLabel(item.state) + (item.legacy ? " · " + t("历史状态（未经本次验收）") : "") });
      for (const target of new Set([item.sourcePath, item.resultPath])) {
        if (target && target !== path) {
          const link = row.createEl("button", { cls: "sd-task-open", text: target });
          link.onclick = () => { if (api.isReadablePath(target)) void openKnowledge(plugin.app, target, true); };
        }
      }
    }
    for (const check of checks) {
      if (links.some(link => link.sourcePath === path && link.text === check.text && link.state !== "cancelled")) continue;
      const pending = data.pendingWrites.some(p => p.tool === "delegate_task" && !p.stale && p.request.args.sourcePath === path && p.request.args.text === check.text);
      const row = body.createDiv({ cls: "sd-task-meta" });
      row.createSpan({ text: check.text });
      const button = row.createEl("button", { text: pending ? t("待审") : t("委派验证") });
      button.disabled = pending;
      button.onclick = () => {
        if (button.disabled) return;
        button.disabled = true;
        void api.delegateTask(path, check.line, false, undefined, check.text).then(result => {
          new Notice("pending" in result ? t("待审") : t("已委派 Agent"));
          return draw();
        }).catch(error => { button.disabled = false; new Notice(error instanceof Error ? error.message : t("操作失败")); });
      };
    }
    if (!links.length && !checks.length) body.createSpan({ text: t("没有待验证项或关联任务") });
  };
  details.ontoggle = () => { void draw().catch(() => new Notice(t("任务加载失败"))); };
}
