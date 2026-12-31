import { Notice } from "obsidian";
import type { DashboardView } from "../../dashboard-view";
import type { TaskItem } from "../../../features/tasks";
import { executeTaskAction } from "../../../agent/task-ledger";
import type { TaskAction, TaskState } from "../../../agent/task-state";
import { confirmAction } from "../../../ui/confirm-modal";
import { t } from "../../../i18n";

export function taskStateLabel(state: TaskState): string {
  const labels: Record<TaskState, string> = {
    queued: t("待认领"), running: t("执行中"), review: t("待验收"), completed: t("已完成"),
    blocked: t("已阻塞"), cancelled: t("已取消"), uncertain: t("待核查"),
  };
  return labels[state];
}

export function renderTaskActions(view: DashboardView, row: HTMLElement, task: TaskItem): void {
  if (!task.memoId) return;
  const state = task.taskState ?? "queued";
  row.createDiv({ cls: "sd-task-meta", text: [taskStateLabel(state), task.taskOwner, task.leaseExpired ? t("租约已过期") : "", `v${task.taskRevision ?? 0}`].filter(Boolean).join(" · ") });
  if (task.taskResult) {
    const link = row.createEl("button", { text: task.taskResult });
    link.onclick = () => void view.plugin.app.workspace.openLinkText(task.taskResult!, "", false);
  }
  const actions = row.createDiv({ cls: "sd-task-actions" });
  const input = actions.createEl("input", { attr: { type: "text", placeholder: t("追加要求或核查说明") } });
  const button = (action: TaskAction, title: string, requireText = false) => {
    const btn = actions.createEl("button", { text: title });
    btn.onclick = () => {
      const text = input.value.trim();
      if (requireText && !text) { new Notice(t("请先填写说明")); return; }
      btn.disabled = true;
      void confirmAction(view.app, title).then(async ok => {
        if (!ok) return;
        const commandId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
        await executeTaskAction(view.plugin.agentApi, action, task.memoId!, undefined, true, { taskRaw: { revision: task.taskRevision ?? 0, commandId, text } });
        view.render();
      }).catch(error => new Notice(error instanceof Error ? error.message : t("操作失败"))).finally(() => { btn.disabled = false; });
    };
  };
  if (state === "queued") button("claim", t("认领"));
  if (state === "review") button("accept", t("验收通过"));
  else if (["queued", "running"].includes(state)) button("accept", t("人工完成"));
  if (state === "uncertain" || state === "blocked" || task.leaseExpired) button("requeue", t("核查后重新排队"), state === "uncertain");
  if (!["uncertain", "completed", "cancelled"].includes(state)) {
    button("append", t("追加要求"), true);
    button("steer", t("纠偏并撤回租约"), true);
    button("block", t("阻塞任务"));
  }
  button("cancel", t("取消任务"), state === "uncertain");
}
