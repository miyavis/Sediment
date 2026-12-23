import { dialogTitle, dialogActions } from "./dialog-layout";
import { App, Modal, Notice } from "obsidian";
import type { DiagnosticRecord } from "../types";
import { DIAGNOSTICS_CAP } from "../data/store";
import { localStamp } from "../utils/dates";
import { t, tf } from "../i18n";
import { DIAGNOSTIC_EXPORT_LIMIT, diagnosticExport } from "./diagnostics-pure";

/** 诊断弹窗一次最多渲染的行数；与复制导出共用同一上限，所见即所导出。 */
const DISPLAY_LIMIT = DIAGNOSTIC_EXPORT_LIMIT;

/** 把诊断分类 id 转成可读文本，避免把内部枚举直接暴露给用户。 */
function categoryLabel(category: DiagnosticRecord["category"]): string {
  if (category === "migration") return t("迁移");
  if (category === "security") return t("安全");
  if (category === "performance") return t("性能");
  return t("存储");
}

/** 真实环境诊断日志：迁移、安全拒绝、性能与存储事件。 */
export class DiagnosticsModal extends Modal {
  constructor(
    app: App,
    private records: DiagnosticRecord[]
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("sd-diagnostics-modal");
    dialogTitle(this, t("诊断日志"));
    contentEl.createDiv({
      cls: "sd-card-sub",
      text: t("这里记录数据迁移、Agent 权限拒绝、慢查询与存储异常。不含令牌或笔记正文。"),
    });
    const list = contentEl.createDiv({ cls: "sd-diagnostic-list" });
    if (this.records.length === 0) {
      list.createDiv({ cls: "sd-empty", text: t("暂无诊断事件。") });
    }
    for (const record of this.records.slice(0, DISPLAY_LIMIT)) {
      const row = list.createDiv({ cls: `sd-diagnostic-row is-${record.category}` });
      row.createSpan({ cls: "sd-diagnostic-time", text: localStamp(record.time, true) });
      row.createSpan({ cls: "sd-diagnostic-tag", text: categoryLabel(record.category) });
      row.createSpan({ cls: "sd-diagnostic-msg", text: record.message });
      if (record.detail) row.createDiv({ cls: "sd-diagnostic-detail", text: record.detail });
    }
    // 存储上限 DIAGNOSTICS_CAP 条，弹窗只渲染前 DISPLAY_LIMIT 条：超出时明确告知还有更多。
    if (this.records.length > DISPLAY_LIMIT) {
      list.createDiv({
        cls: "sd-card-sub sd-diagnostic-more",
        text: tf("还有更多：共 {total} 条，仅显示前 {shown} 条（诊断日志最多保留 {cap} 条）。", {
          total: this.records.length,
          shown: DISPLAY_LIMIT,
          cap: DIAGNOSTICS_CAP,
        }),
      });
    }
    dialogActions(contentEl).createEl("button", { text: t("复制日志") }).onclick = () => {
      const { text, exported, total } = diagnosticExport(this.records);
      void navigator.clipboard
        .writeText(text)
        .then(() =>
          new Notice(
            exported < total
              ? tf("已复制前 {shown} 条（共 {total} 条，未展示部分不在导出中）", { shown: exported, total })
              : t("日志已复制")
          )
        )
        .catch(() => new Notice(t("复制失败，请手动选择文本")));
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
