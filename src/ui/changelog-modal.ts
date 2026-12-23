import { dialogTitle } from "./dialog-layout";
import { App, Component, MarkdownRenderer, Modal } from "obsidian";
import { CHANGELOG } from "../changelog";
import { t } from "../i18n";

/** 展示由 CHANGELOG.md 同步进插件的增量更新记录。 */
export class ChangelogModal extends Modal {
  private component = new Component();

  constructor(app: App) {
    super(app);
  }

  onOpen(): void {
    this.component.load();
    const { contentEl } = this;
    // 宽度必须落在外层 .modal 上；只改 contentEl 会让弹窗仍是全宽、内部内容缩成窄条。
    this.containerEl.addClass("sd-changelog-modal-container");
    contentEl.addClass("sd-changelog-modal");
    dialogTitle(this, t("Sediment 更新记录"));
    const body = contentEl.createDiv({ cls: "sd-changelog-body" });
    void MarkdownRenderer.render(this.app, CHANGELOG, body, "", this.component);
  }

  onClose(): void {
    this.component.unload();
    this.contentEl.empty();
  }
}
