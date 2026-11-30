import { App, Modal, Notice } from "obsidian";
import { t } from "../i18n";
import { dateKey, hhmm } from "../utils/dates";

type QuickEntryKind = "memo" | "task";

/** 命令「记一条速记」弹出的轻量输入框：可切到待办模式，带日期/时间。 */
export class QuickMemoModal extends Modal {
  private text = "";
  private tags = "";
  private kind: QuickEntryKind = "memo";
  private date = dateKey(new Date());
  private time = hhmm(new Date());

  constructor(
    app: App,
    private onSubmit: (text: string, tags: string[]) => void,
    private onTask?: (text: string, date: string, time: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("sd-modal");
    contentEl.createEl("h2", { text: t("记一条速记") });

    // 类型切换：速记 / 待办。
    const modeRow = contentEl.createDiv({ cls: "sd-modal-modes" });
    for (const kind of ["memo", "task"] as const) {
      const label = kind === "memo" ? t("速记") : t("待办");
      const btn = modeRow.createEl("button", { text: label });
      if (kind === this.kind) btn.addClass("is-active");
      btn.onclick = () => {
        if (this.kind === kind) return;
        this.kind = kind;
        modeRow.querySelectorAll("button").forEach((node) => node.toggleClass("is-active", node === btn));
        this.renderFields();
      };
    }

    this.fields = contentEl.createDiv({ cls: "sd-modal-fields" });
    this.renderFields();

    const actions = contentEl.createDiv({ cls: "sd-modal-actions" });
    const cancel = actions.createEl("button", { text: t("取消") });
    cancel.onclick = () => this.close();
    const save = actions.createEl("button", { cls: "mod-cta", text: t("保存") });
    save.onclick = () => this.doSubmit();
  }

  private fields!: HTMLElement;

  /** 待办模式多显示日期/时间两栏；切换时重建输入区（text/tags 状态保留）。 */
  private renderFields(): void {
    this.fields.empty();
    const area = this.fields.createEl("textarea", { cls: "sd-modal-input" });
    area.placeholder = this.kind === "memo" ? t("想到什么，随手记下…") : t("要做什么？");
    area.rows = 5;
    area.value = this.text;
    area.addEventListener("input", () => { this.text = area.value; });
    area.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        this.doSubmit();
      }
    });

    if (this.kind === "task") {
      const dt = this.fields.createDiv({ cls: "sd-modal-datetime" });
      const dateLabel = dt.createDiv();
      dateLabel.createSpan({ text: t("日期") });
      const dateInput = dateLabel.createEl("input", { type: "date" });
      dateInput.value = this.date;
      dateInput.addEventListener("input", () => { this.date = dateInput.value; });
      const timeLabel = dt.createDiv();
      timeLabel.createSpan({ text: t("时间") });
      const timeInput = timeLabel.createEl("input", { type: "time" });
      timeInput.value = this.time;
      timeInput.addEventListener("input", () => { this.time = timeInput.value; });
    } else {
      const tagRow = this.fields.createDiv({ cls: "sd-modal-tags" });
      tagRow.createSpan({ text: t("标签（空格分隔）") });
      const tagInput = tagRow.createEl("input", { type: "text", placeholder: t("灵感 阅读") });
      tagInput.value = this.tags;
      tagInput.addEventListener("input", () => { this.tags = tagInput.value; });
    }
    area.focus();
  }

  /** 空文本不静默丢弃：明确提示未保存，弹窗保持打开。 */
  private doSubmit(): void {
    if (!this.text.trim()) {
      new Notice(t("内容为空，未保存"));
      return;
    }
    if (this.kind === "task") {
      if (!this.date) {
        new Notice(t("请选择日期"));
        return;
      }
      this.onTask?.(this.text.trim(), this.date, this.time);
      this.close();
      return;
    }
    const tags = this.tags
      .split(/\s+/)
      .map((tag) => tag.replace(/^#/, ""))
      .filter(Boolean);
    this.onSubmit(this.text, tags);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
