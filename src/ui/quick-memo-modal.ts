import { App, Modal, Notice } from "obsidian";
import { dialogTitle, dialogActions } from "./dialog-layout";
import { t } from "../i18n";

/** 命令「记一条速记」弹出的轻量输入框。 */
export class QuickMemoModal extends Modal {
  private text = "";
  private tags = "";
  private busy = false;
  private saveButton: HTMLButtonElement | null = null;

  /** 返回 null 表示未写入（例如 #todo 内容为空），弹窗保留以便用户修改。 */
  constructor(app: App, private onSubmit: (text: string, tags: string[]) => unknown) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("sd-modal");
    dialogTitle(this, t("记一条速记"));

    const area = contentEl.createEl("textarea", { cls: "sd-modal-input" });
    area.placeholder = t("想到什么，随手记下…");
    area.rows = 6;
    area.addEventListener("input", () => {
      this.text = area.value;
    });
    // Ctrl/Cmd+Enter 快捷提交，与速记面板输入框同款手感。
    area.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void this.doSubmit();
      }
    });

    const tagRow = contentEl.createDiv({ cls: "sd-modal-tags" });
    tagRow.createSpan({ text: t("标签（空格分隔）") });
    const tagInput = tagRow.createEl("input", { type: "text", placeholder: t("灵感 阅读") });
    tagInput.addEventListener("input", () => {
      this.tags = tagInput.value;
    });

    const actions = dialogActions(contentEl, "sd-modal-actions");
    const cancel = actions.createEl("button", { text: t("取消") });
    cancel.onclick = () => this.close();
    const save = actions.createEl("button", { cls: "mod-cta", text: t("保存") });
    this.saveButton = save;
    save.onclick = () => void this.doSubmit();

    area.focus();
  }

  /** 空文本不静默丢弃：明确提示未保存，弹窗保持打开。写入失败同样保留输入。 */
  private async doSubmit(): Promise<void> {
    if (this.busy) return;
    if (!this.text.trim()) {
      new Notice(t("内容为空，未保存"));
      return;
    }
    const text = this.text;
    const tags = this.tags
      .split(/\s+/)
      .map((tag) => tag.replace(/^#/, ""))
      .filter(Boolean);
    this.busy = true;
    if (this.saveButton) {
      this.saveButton.disabled = true;
      this.saveButton.setText(t("保存中…"));
    }
    try {
      const result = await this.onSubmit(text, tags);
      // null 明确表示未写入；undefined 多半是回调漏了 return，同样不能当成功关弹窗。
      if (result === null || result === undefined) {
        new Notice(t("未写入任何内容，请检查输入"));
        return;
      }
      this.close();
    } catch (error) {
      new Notice(`${t("保存失败")}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
      if (this.saveButton && this.saveButton.isConnected) {
        this.saveButton.disabled = false;
        this.saveButton.setText(t("保存"));
      }
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
