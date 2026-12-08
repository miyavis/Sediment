/** 草稿审核：AI 沉淀草稿的预览、采纳归档、合并与驳回。 */
import { Notice, TFile } from "obsidian";
import { DraftPreviewModal } from "../../../ui/draft-preview-modal";
import { confirmAction } from "../../../ui/confirm-modal";
import { frontmatterOf } from "../../../utils/vault";
import { t, tf } from "../../../i18n";
import { WORK_MODE_LABELS } from "../../../agent/work-mode";
import type { DashboardView } from "../../dashboard-view";
import { auditEmptyCard } from "./agent-common";

/** 扫描 vault 中 sediment_status=draft 的笔记（徽章计数与草稿卡共用同一口径）。 */
export function listDraftFiles(view: DashboardView): TFile[] {
  return view.agentScan().drafts;
}

export function renderDrafts(view: DashboardView, root: HTMLElement): void {
  const drafts = view.agentScan().drafts;
  if (drafts.length === 0) {
    auditEmptyCard(root, t("沉淀草稿"), t("暂无草稿；Agent 产出的沉淀会进入这里等待审核。"));
    return;
  }
  const card = root.createDiv({ cls: "sd-card" });
  const head = card.createDiv({ cls: "sd-card-head" });
  head.createDiv({ cls: "sd-card-title", text: t("沉淀草稿") });
  const mode = view.plugin.store.settings.agentWorkMode;
  card.createDiv({
    cls: "sd-card-sub",
    text: t("当前工作模式：") + (WORK_MODE_LABELS[mode] ? t(WORK_MODE_LABELS[mode]) : mode) +
      t("。沉淀草稿需手动审核；「确认后写入」档下 Agent 的写操作会挂起在「待审写入」列表，采纳后才落盘；「自动执行」档不挂起。"),
  });
  // 截断展示时卡头给出总数，避免用户误以为只有 20 份。
  if (drafts.length > 20) head.createDiv({ cls: "sd-card-sub", text: tf("共 {n} 份草稿", { n: drafts.length }) });
  const list = card.createDiv({ cls: "sd-draft-list" });
  for (const file of drafts.slice(0, 20)) {
    const item = list.createDiv({ cls: "sd-draft-card" });
    const title = item.createEl("button", { cls: "sd-draft-title", text: file.basename });
    title.onclick = () => void view.plugin.app.workspace.openLinkText(file.path, "", false);
    const cache = view.plugin.app.metadataCache.getFileCache(file);
    const category = String(cache?.frontmatter?.category ?? t("未分类"));
    item.createDiv({ cls: "sd-card-sub", text: `${category} · ${file.path}` });
    const actions = item.createDiv({ cls: "sd-draft-actions" });
    actions.createEl("button", { text: t("查看原文") }).onclick = () => {
      void view.plugin.app.vault.read(file).then((content) => {
        new DraftPreviewModal(view.plugin.app, file.basename, content).open();
      }).catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
    };
    actions.createEl("button", { text: t("采纳并归档") }).onclick = () => {
      // 与「驳回删除」「完成待办」一致：状态变更先二次确认，再绕过 confirm 挂起直接落盘。
      void confirmAction(view.plugin.app, t("确认采纳该草稿并归档？")).then((ok) => {
        if (!ok) return;
        void view.plugin.agentApi
          .updateFrontmatter(file.path, { sediment_status: "accepted" }, undefined, true)
          .then(() => {
            new Notice(t("已采纳"));
            view.render();
          })
          .catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
      });
    };
    actions.createEl("button", { text: t("合并到关联笔记") }).onclick = () => {
      void mergeDraft(view, file).catch((error) =>
        new Notice(error instanceof Error ? error.message : t("操作失败"))
      );
    };
    actions.createEl("button", { text: t("驳回删除") }).onclick = () => {
      void confirmAction(
        view.plugin.app,
        t("确认驳回并移入回收站？草稿可在回收站恢复。")
      ).then((ok) => {
        if (!ok) return;
        void view.plugin.app.fileManager.trashFile(file).then(() => {
          new Notice(t("已驳回并移入回收站"));
          view.render();
        }).catch((error) => new Notice(error instanceof Error ? error.message : t("操作失败")));
      });
    };
  }
}

export async function mergeDraft(view: DashboardView, file: TFile): Promise<void> {
  const cache = view.plugin.app.metadataCache.getFileCache(file);
  const links = frontmatterOf(cache)?.links;
  const first = Array.isArray(links) && links.length > 0 ? String(links[0]) : "";
  if (!first) {
    new Notice(t("这张草稿没有关联笔记，无法合并"));
    return;
  }
  const target = view.plugin.app.vault
    .getMarkdownFiles()
    .find((item) => item.basename === first || item.path === first);
  if (!target) {
    new Notice(tf("找不到关联笔记：{name}", { name: first }));
    return;
  }
  if (!(await confirmAction(view.plugin.app, t("合并后草稿将移入回收站，是否继续？")))) return;
  const source = await view.plugin.app.vault.read(file);
  const body = source.replace(/^---[\s\S]*?---\s*/, "");
  await view.plugin.app.vault.process(target, (data) => `${data.trimEnd()}\n\n${body.trim()}\n`);
  try {
    await view.plugin.app.fileManager.trashFile(file);
  } catch (error) {
    // 正文已追加成功；草稿没删掉只提示手动处理，不重试追加（否则内容会重复）。
    console.error("[sediment] 合并草稿后移入回收站失败", error);
    new Notice(tf("已合并到 {name}，但草稿未能移入回收站，请手动删除以免重复合并", { name: target.basename }));
    view.render();
    return;
  }
  new Notice(tf("已合并到 {name}", { name: target.basename }));
  view.render();
}
