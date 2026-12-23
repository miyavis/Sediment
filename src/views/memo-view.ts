import { knowledgeTree, openKnowledge, type KnowledgeBranch } from "../features/knowledge-tree";
import { enabled } from "../modules";
import { ItemView, Notice, TFile, type WorkspaceLeaf } from "obsidian";
import { confirmAction } from "../ui/confirm-modal";
import type { SedimentPlugin } from "../main";
import { exportMemoCard } from "../features/embed";
import type { MemoRecord } from "../types";
import { addDays, dateKey } from "../utils/dates";
import { SEDIMENT_MEMO_ICON_ID } from "../ui/logo";
import { ensureFolder, frontmatterOf, normalizeFolder } from "../utils/vault";
import { t, tf } from "../i18n";

export const MEMO_VIEW_TYPE = "sediment-memo";

type MemoTab = "tasks" | "all" | "review" | "walk" | "tags" | "knowledge";

/** 右侧栏速记面板：输入、图片附件、搜索、回顾、漫步与标签树。 */
/**
 * 漫步关联度分词：中文取相邻二字词，拉丁/数字取整词。
 * CJK 口径与 tracker / 语义分词一致（Unicode 脚本属性），并按码点切分，
 * 扩展区生僻字既不漏召回，也不会被切成孤立代理项。
 */
export function memoWalkTokens(text: string): string[] {
  const clean = text.toLowerCase().replace(/[#[\]()]/g, " ");
  const bigrams: string[] = [];
  for (const run of clean.match(/\p{Script=Han}+/gu) ?? []) {
    const chars = [...run];
    for (let index = 0; index < chars.length - 1; index += 1) {
      bigrams.push(chars[index] + chars[index + 1]);
    }
  }
  return [...bigrams, ...(clean.match(/[a-z0-9]+/g) ?? [])];
}

export class MemoView extends ItemView {
  private tab: MemoTab = "all";
  private showMoreTabs = false;
  private filter = "";
  private walkId: string | null = null;
  private showArchived = false;
  /** 搜索输入防抖：逐键全量重建最多 2000 条卡片会明显卡顿。 */
  private filterTimer: number | null = null;
  private knowledgeQuery = "";
  private knowledgeSort = "mtime";
  private expandedFolders = new Set<string>();
  /** 键盘切换页签后整页重建，焦点需回到新的活动页签。 */
  private focusTabAfterRender = false;
  private draftText = "";
  private draftTags = "";
  private readonly panelId = "sd-memo-panel";

  constructor(leaf: WorkspaceLeaf, private plugin: SedimentPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return MEMO_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("速记");
  }

  getIcon(): string {
    return SEDIMENT_MEMO_ICON_ID;
  }

  async onOpen(): Promise<void> {
    this.render();
    this.registerEvent(this.plugin.app.workspace.on("file-open", () => this.refreshContent()));
  }

  async onClose(): Promise<void> {
    if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
    this.filterTimer = null;
  }

  /** 只刷新列表和沉淀区，不碰用户正在输入的速记框。 */
  refreshContent(): void {
    if (!enabled(this.plugin.store.settings, "memo")) return;
    // 用户正在输入（速记/搜索/标签）时跳过整块重绘，避免焦点与未提交内容被 file-open 冲掉。
    const active = activeDocument.activeElement;
    if (active && this.contentEl.contains(active)) {
      const tag = active.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (active as HTMLElement).isContentEditable) return;
    }
    if (this.tab !== "all") {
      this.render();
      return;
    }
    const root = this.contentEl;
    root.querySelector(".sd-memo-list")?.remove();
    root.querySelector(".sd-knowledge-inline")?.remove();
    root.querySelector(".sd-context-card")?.remove();
    this.renderList(root.querySelector<HTMLElement>(".sd-memo-panel") ?? root);

  }

  private findScroller(): HTMLElement | null {
    return this.containerEl.closest<HTMLElement>(".view-content") ?? this.containerEl.parentElement;
  }

  render(): void {
    const root = this.contentEl;
    const scroller = this.findScroller();
    const scrollTop = scroller?.scrollTop ?? 0;
    const draft = root.querySelector<HTMLTextAreaElement>(".sd-memo-input");
    if (draft) {
      this.draftText = draft.value;
      this.draftTags = root.querySelector<HTMLInputElement>(".sd-memo-row input")?.value ?? "";
    }
    root.empty();
    if (!enabled(this.plugin.store.settings, "memo")) {
      root.createEl("p", { text: t("速记已关闭，可在扩展模块中开启。") });
      return;
    }
    root.addClass("sd-memo-view");
    root.setAttribute("data-density", this.plugin.store.settings.layoutDensity);
    root.toggleClass("is-reduced-motion", this.plugin.store.settings.reducedMotion);

    if (this.tab === "tasks" && !enabled(this.plugin.store.settings, "tasks")) this.tab = "all";
    const tabs = root.createDiv({
      cls: "sd-memo-tabs",
      attr: { role: "tablist", "aria-label": t("速记页签") },
    });
    const tabButtons: HTMLButtonElement[] = [];
    const tabAttrs = (key: MemoTab) => ({
      role: "tab",
      id: `sd-memo-tab-${key}`,
      "aria-selected": key === this.tab ? "true" : "false",
      "aria-controls": this.panelId,
      // roving tabindex：只有当前页签可 Tab 聚焦，其余用方向键移动。
      tabindex: key === this.tab ? "0" : "-1",
    });
    const bindTabKeys = (button: HTMLButtonElement): void => {
      button.onkeydown = (event: KeyboardEvent) => {
        const index = tabButtons.indexOf(button);
        let next = -1;
        if (event.key === "ArrowRight") next = (index + 1) % tabButtons.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabButtons.length) % tabButtons.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabButtons.length - 1;
        if (next < 0) return;
        event.preventDefault();
        // 方向键只移动焦点；回车/空格由原生按钮 click 触发切换。
        tabButtons[next]?.focus();
      };
    };
    const primary = tabs.createEl("button", {
      cls: `sd-memo-tab ${this.tab === "all" ? "is-active" : ""}`,
      text: t("速记"),
      attr: tabAttrs("all"),
    });
    tabButtons.push(primary);
    bindTabKeys(primary);
    primary.onclick = () => {
      this.tab = "all";
      this.focusTabAfterRender = true;
      this.render();
    };
    for (const key of ["tasks", "knowledge"] as const) {
      if (key === "tasks" && !enabled(this.plugin.store.settings, "tasks")) continue;
      const button = tabs.createEl("button", { cls: "sd-memo-tab" + (this.tab === key ? " is-active" : ""),
        text: key === "tasks" ? t("待办") : t("知识"), attr: tabAttrs(key) });
      tabButtons.push(button);
      bindTabKeys(button);
      button.onclick = () => { this.tab = key; this.showMoreTabs = false; this.focusTabAfterRender = true; this.render(); };
    }
    const more = tabs.createEl("button", {
      cls: `sd-memo-tab sd-memo-more ${this.showMoreTabs || ["review", "tags", "walk"].includes(this.tab) ? "is-active" : ""}`,
      text: t("更多"),
      attr: { "aria-expanded": this.showMoreTabs ? "true" : "false" },
    });
    more.onclick = () => {
      this.showMoreTabs = !this.showMoreTabs;
      this.render();
    };
    if (this.showMoreTabs || ["review", "tags", "walk"].includes(this.tab)) {
      const secondary = root.createDiv({ cls: "sd-memo-subtabs" });
      const options: Array<[MemoTab, string]> = [
        ["review", t("回顾")],
        ...(this.plugin.store.settings.showMemoWander ? [["walk", t("漫步")] as [MemoTab, string]] : []),
        ["tags", t("标签")],

      ];
      if (!this.plugin.store.settings.showMemoWander && this.tab === "walk") this.tab = "all";
      for (const [key, label] of options) {
        const button = secondary.createEl("button", {
          cls: `sd-memo-tab ${key === this.tab ? "is-active" : ""}`,
          text: label,
          attr: tabAttrs(key),
        });
        tabButtons.push(button);
        bindTabKeys(button);
        button.onclick = () => {
          this.tab = key;
          this.showMoreTabs = true;
          this.focusTabAfterRender = true;
          this.render();
        };
      }
    }

    const panel = root.createDiv({
      cls: "sd-memo-panel",
      attr: { id: this.panelId, role: "tabpanel", "aria-labelledby": `sd-memo-tab-${this.tab}` },
    });
    if (this.tab === "all") this.renderAll(panel);
    else if (this.tab === "review") this.renderReview(panel);
    else if (this.tab === "walk") this.renderWalk(panel);
    else if (this.tab === "tags") this.renderTags(panel);
    else if (this.tab === "tasks") void this.renderTaskPanel(panel).catch(error => new Notice(String(error)));
    else {
      const tools = panel.createDiv({ cls: "sd-library-tools" });
      const input = tools.createEl("input", { type: "search", placeholder: t("搜索知识"), attr: { "aria-label": t("搜索知识") } });
      const sort = tools.createEl("select", { attr: { "aria-label": t("知识") } });
      sort.createEl("option", { value: "mtime", text: t("最近修改") });
      sort.createEl("option", { value: "ctime", text: t("最近新增") });
      sort.createEl("option", { value: "draft", text: t("沉淀草稿") });
      input.value = this.knowledgeQuery;
      sort.value = this.knowledgeSort;
      const folder = normalizeFolder(this.plugin.store.settings.knowledgeFolder);
      const files = folder ? this.app.vault.getMarkdownFiles().filter(f => f.path.startsWith(folder + "/")) : [];
      const results = panel.createDiv();
      const show = () => {
        results.empty();
        this.knowledgeQuery = input.value;
        this.knowledgeSort = sort.value;
        this.renderKnowledge(results, files, folder);
      };
      input.oninput = show;
      sort.onchange = show;
      show();
      this.renderContext(panel);
    }
    if (this.focusTabAfterRender) {
      this.focusTabAfterRender = false;
      root.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="true"]`)?.focus();
    }

    if (scroller) {
      window.requestAnimationFrame(() => {
        scroller.scrollTop = scrollTop;
      });
    }
  }

  private async renderTaskPanel(root: HTMLElement): Promise<void> {
    const tasks = await this.plugin.tasks.listGrouped();
    const sections = [
      [t("今日"), tasks.today], [t("逾期"), tasks.overdue], [t("未来"), tasks.future],
      [t("未安排"), tasks.unscheduled],
      [t("Agent 待办"), enabled(this.plugin.store.settings, "agentTasks") ? tasks.agent : []],
      [t("已完成"), (await this.plugin.tasks.list("all")).filter(r => r.checked)],
    ] as const;
    for (const [label, rows] of sections) {
      if (!rows.length) continue;
      const group = root.createEl("details");
      group.open = label !== t("已完成");
      group.createEl("summary", { text: label + " · " + rows.length });
      for (const row of rows) {
        const item = group.createDiv({ cls: "sd-task-item" });
        if (row.path && !row.checked) {
          const box = item.createEl("input", { type: "checkbox", attr: { "aria-label": row.text } });
          box.onchange = async () => {
            box.disabled = true;
            try { await this.plugin.tasks.complete(row.path, row.line, row.text); }
            catch (error) { new Notice(String(error)); }
            this.render();
          };
        }
        const button = item.createEl("button", { cls: "sd-task-open", text: row.text });
        const path = row.path || row.sourcePath;
        if (path) button.onclick = () => void this.app.workspace.openLinkText(path, "", false);
        else button.disabled = true;
      }
    }
    if (!root.childElementCount) root.createDiv({ cls: "sd-empty", text: t("暂无待办") });
  }

  private renderAll(root: HTMLElement): void {
    const form = root.createDiv({ cls: "sd-memo-form" });
    const area = form.createEl("textarea", { cls: "sd-memo-input" });
    area.placeholder = !enabled(this.plugin.store.settings, "tasks") ? t("想到什么，随手记下…") : t("想到什么，随手记下…（可粘贴图片）\n例：#todo 明天 15:00 功能A: 设计 | 实现");
    area.rows = 3;
    const row = form.createDiv({ cls: "sd-memo-row" });
    const tagInput = row.createEl("input", { type: "text", placeholder: t("标签，空格分隔") });
    area.value = this.draftText;
    tagInput.value = this.draftTags;
    const submit = row.createEl("button", { cls: "mod-cta", text: t("记一条") });

    // 常用标签快捷按钮：#todo 插正文开头（触发待办），其它标签加到标签框。
    const shortcuts = form.createDiv({ cls: "sd-memo-shortcuts" });
    for (const tag of ["todo", "to-agent", "idea"]) {
    if (tag === "todo" && !enabled(this.plugin.store.settings, "tasks")) continue;
    if (tag === "to-agent" && !enabled(this.plugin.store.settings, "agentTasks")) continue;
      const btn = shortcuts.createEl("button", { text: `#${tag}`, attr: { title: t("点击插入标签") } });
      btn.onclick = () => {
        if (tag === "todo") {
          if (!/^\s*#todo\b/i.test(area.value)) {
            // 插入可直接改写的样例，选中样例部分，用户打字即替换，不必记语法。
            const example = t("#todo 明天 15:00 功能A:\n- 设计\n- 实现\n- 测试");
            area.value = `${example}\n${area.value}`;
            area.focus();
            area.setSelectionRange("#todo ".length, example.length);
          } else {
            area.focus();
            area.setSelectionRange(0, 0);
          }
        } else if (!new RegExp(`(^|\\s)#${tag}\\b`).test(tagInput.value)) {
          tagInput.value = `${tagInput.value.trim()} #${tag}`.trim();
          tagInput.focus();
        }
      };
    }

    area.addEventListener("paste", (event) => {
      const data = event.clipboardData;
      if (!data) return;
      const images = Array.from(data.items).filter((item) => item.type.startsWith("image/"));
      if (images.length === 0) return;
      // 图文混排剪贴板（Word/Excel/网页复制）优先保留文本粘贴，不吞用户想贴的文字。
      if (data.getData("text/plain").trim().length > 0) return;
      event.preventDefault();
      for (const item of images) void this.attachImage(item.getAsFile());
    });

    const doSubmit = (): void => {
      const text = area.value.trim();
      if (!text) return;
      const tags = tagInput.value
        .split(/\s+/)
        .map((tag) => tag.replace(/^#/, ""))
        .filter(Boolean);
      void this.plugin.memos.add(text, tags).then((memo) => {
        if (!memo) return;
        area.value = "";
        tagInput.value = this.draftTags = this.draftText = "";
        this.walkId = memo.id;
        this.renderList(root);
        area.focus();
      }).catch((error: unknown) => {
        new Notice(tf("速记写入失败：{error}", {
          error: error instanceof Error ? error.message : String(error),
        }));
      });
    };
    submit.onclick = doSubmit;
    area.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        doSubmit();
      }
    });

    const filterRow = root.createDiv({ cls: "sd-memo-filter" });
    const filterInput = filterRow.createEl("input", {
      type: "text",
      placeholder: t("搜索速记 / 输入 #标签 筛选"),
    });
    filterInput.value = this.filter;
    filterInput.addEventListener("input", () => {
      if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
      this.filterTimer = window.setTimeout(() => {
        this.filterTimer = null;
        this.filter = filterInput.value.trim().toLowerCase();
        this.renderList(root);
      }, 120);
    });
    filterRow.createSpan({ cls: "sd-memo-count" });
    const archiveLabel = filterRow.createEl("label", { cls: "sd-archive-toggle" });
    const archiveBox = archiveLabel.createEl("input", { type: "checkbox" });
    archiveBox.checked = this.showArchived;
    archiveLabel.createSpan({ text: t("含归档") });
    archiveBox.addEventListener("change", () => {
      this.showArchived = archiveBox.checked;
      this.renderList(root);
    });

    this.renderList(root.querySelector<HTMLElement>(".sd-memo-panel") ?? root);

  }

  /** 与当前打开的笔记相关的历史速记和工作日志。 */
  private renderContext(root: HTMLElement): void {
    const file = this.plugin.app.workspace.getActiveFile();
    if (!file) return;
    const card = root.createDiv({ cls: "sd-card sd-context-card" });
    card.createDiv({ cls: "sd-card-title", text: tf("与《{name}》相关", { name: file.basename }) });
    const relatedMemos = this.plugin.store.data.memos
      .filter((memo) => memo.text.includes(file.basename) || memo.text.includes(file.path))
      .slice(0, 5);
    const relatedLogs = (enabled(this.plugin.store.settings, "logs") ? this.plugin.store.data.workLogs : [])
      .filter((log) => log.files.some((item) => item === file.path || item.endsWith(`/${file.basename}`)))
      .slice(0, 5);
    if (relatedMemos.length === 0 && relatedLogs.length === 0) {
      card.createDiv({ cls: "sd-empty", text: t("这篇笔记还没有相关的速记或工作日志。") });
      return;
    }
    const list = card.createDiv({ cls: "sd-knowledge-list" });
    for (const memo of relatedMemos) {
      const row = list.createDiv({ cls: "sd-knowledge-item" });
      row.createEl("button", { cls: "sd-knowledge-open", text: `${memo.date} ${memo.time}` });
      row.createDiv({ cls: "sd-knowledge-path", text: memo.text });
    }
    for (const log of relatedLogs) {
      const row = list.createDiv({ cls: "sd-knowledge-item" });
      row.createEl("button", { cls: "sd-knowledge-open", text: `${log.date} ${log.time} · ${log.agent}` });
      row.createDiv({ cls: "sd-knowledge-path", text: log.task });
    }
  }

  /** 粘贴图片：只接受常见位图且限制 10MB，失败要给用户提示而不是 unhandled rejection。 */
  private async attachImage(file: File | null): Promise<void> {
    if (!file) return;
    const types: Record<string, string> = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/gif": "gif",
      "image/webp": "webp",
    };
    const extension = types[file.type.toLowerCase()];
    if (!extension) {
      new Notice(t("只支持 PNG / JPEG / GIF / WebP 图片"));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      new Notice(t("图片超过 10MB，未插入"));
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const name = `${Date.now()}.${extension}`;
      const config = this.plugin.app.vault as unknown as {
        getConfig?: (key: string) => string;
      };
      const folder = normalizeFolder(config.getConfig?.("attachmentFolderPath") ?? "attachments");
      await ensureFolder(this.plugin.app.vault, folder);
      const path = folder ? `${folder}/${name}` : name;
      await this.plugin.app.vault.createBinary(path, buffer);
      const area = this.contentEl.querySelector<HTMLTextAreaElement>(".sd-memo-input");
      if (area) {
        area.value += ` ![[${name}]]`;
        area.focus();
      }
      new Notice(t("图片已插入速记"));
    } catch (error) {
      new Notice(tf("图片插入失败：{error}", {
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  private renderList(root: HTMLElement): void {
    // 在同级锚点处替换列表，而不是每次都追加到容器末尾——
    // 否则输入搜索词时结果会跳到知识/上下文区下面，看起来像「搜索没效果」。
    const existing = root.querySelector(".sd-memo-list");
    const list = createDiv({ cls: "sd-memo-list" });
    if (existing) existing.replaceWith(list);
    else root.appendChild(list);
    let memos = this.plugin.store.data.memos.slice();
    if (!this.showArchived) memos = memos.filter((memo) => !memo.archived);
    if (this.filter) {
      const term = this.filter.replace(/^#/, "");
      memos = memos.filter(
        (memo) =>
          memo.text.toLowerCase().includes(term) ||
          memo.tags.some((tag) => tag.toLowerCase().includes(term)) ||
          memo.date.includes(term)
      );
    }
    const countEl = root.querySelector(".sd-memo-count");
    if (countEl) countEl.setText(tf("匹配 {n} 条", { n: memos.length }));
    if (memos.length === 0) {
      list.createDiv({ cls: "sd-empty", text: t("还没有速记，或没有匹配的速记。") });
      return;
    }
    let currentDate = "";
    for (const memo of memos) {
      if (memo.date !== currentDate) {
        currentDate = memo.date;
        list.createDiv({ cls: "sd-memo-date", text: currentDate });
      }
      list.appendChild(this.memoCard(memo));
    }
  }

  private memoStatusLabel(memo: MemoRecord): string {
    if (memo.archived) return t("已归档");
    if (memo.converted) return t("已沉淀");
    if (memo.tags.includes("to-agent")) return t("已委派 Agent");
    return t("未处理");
  }

  private memoCard(memo: MemoRecord): HTMLElement {
    const card = createDiv({ cls: "sd-memo-card" });
    if (memo.archived) card.addClass("is-archived");
    card.createDiv({ cls: "sd-memo-time", text: memo.archived ? `${memo.time} · ${t("已归档")}` : memo.time });
    card.createDiv({
      cls: "sd-memo-status",
      text: this.memoStatusLabel(memo),
    });
    const textEl = card.createDiv({ cls: "sd-memo-text", text: memo.text });
    // 长文本按行数钳制（CSS line-clamp），提供展开/收起，避免长速记撑爆列表。
    if (memo.text.length > 240 || memo.text.split("\n").length > 6) {
      const toggle = card.createEl("button", { cls: "sd-memo-expand", text: t("展开") });
      toggle.onclick = () => {
        const expanded = !textEl.hasClass("is-expanded");
        textEl.toggleClass("is-expanded", expanded);
        toggle.textContent = expanded ? t("收起") : t("展开");
      };
    }
    if (memo.tags.length > 0) {
      const tags = card.createDiv({ cls: "sd-memo-tags" });
      for (const tag of memo.tags) {
        const button = tags.createEl("button", { cls: "sd-tag", text: `#${tag}` });
        button.onclick = () => {
          this.filter = `#${tag}`;
          this.tab = "all";
          this.render();
        };
      }
    }
    if (memo.sourcePath) {
      const source = card.createEl("button", {
        cls: "sd-memo-source",
        text: `${t("原待办")} · ${memo.sourcePath.split("/").pop()}:${memo.sourceLine ?? 1}`,
      });
      source.onclick = () => void this.openSource(memo.sourcePath, memo.sourceLine);
    }
    const actions = card.createDiv({ cls: "sd-memo-actions" });
    actions.createEl("button", { text: t("复制") }).onclick = () => {
      void navigator.clipboard.writeText(memo.text).then(() => new Notice(t("已复制")));
    };
    actions.createEl("button", { text: t("分享图") }).onclick = () => exportMemoCard(memo, "minimal");
    actions.createEl("button", { text: t("编辑") }).onclick = () => {
      const area = createEl("textarea", { cls: "sd-memo-edit" });
      area.value = memo.text;
      area.rows = Math.min(8, Math.max(3, memo.text.split("\n").length + 1));
      textEl.replaceWith(area);
      area.focus();
      const bar = createDiv({ cls: "sd-memo-edit-bar" });
      const save = bar.createEl("button", { cls: "mod-cta", text: t("保存") });
      const cancel = bar.createEl("button", { text: t("取消") });
      area.after(bar);
      save.onclick = () => {
        void this.plugin.memos.edit(memo.id, area.value).then((updated) => {
          if (updated) this.render();
          else new Notice(t("内容为空，未保存"));
        }).catch((error: unknown) => {
          new Notice(tf("速记更新失败：{error}", {
            error: error instanceof Error ? error.message : String(error),
          }));
        });
      };
      cancel.onclick = () => this.render();
      area.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          save.click();
        } else if (event.key === "Escape") {
          cancel.click();
        }
      });
    };
    actions.createEl("button", { text: memo.archived ? t("取消归档") : t("归档") }).onclick = () => {
      this.plugin.memos.setArchived(memo.id, !memo.archived);
      new Notice(memo.archived ? t("已归档，可在「含归档」中查看") : t("已取消归档"));
      this.render();
    };
    actions.createEl("button", { cls: "sd-memo-delete", text: t("删除") }).onclick = () => {
      void confirmAction(
        this.app,
        t("删除这条速记？日记中对应的速记记录也会一并移除。")
      ).then((ok) => {
        if (!ok) return;
        void this.plugin.memos.remove(memo.id).then(() => this.render()).catch((error: unknown) => {
          new Notice(tf("速记删除失败：{error}", {
            error: error instanceof Error ? error.message : String(error),
          }));
        });
      });
    };
    if (enabled(this.plugin.store.settings, "agentTasks") && !memo.tags.includes("to-agent") && !memo.converted) {
      actions.createEl("button", { text: t("转 Agent") }).onclick = () => {
        memo.tags.push("to-agent");
        this.plugin.store.scheduleSave();
        void this.plugin.memos.syncTags(memo).catch(() => new Notice(t("标签同步失败，日记未更新")));
        new Notice(t("已加入 Agent 待办"));
        this.render();
      };
    }
    return card;
  }

  /** 同一天的回顾固定不变，可换一批；并显示去年今日和上月今日。 */
  private renderReview(root: HTMLElement): void {
    const today = new Date();
    const todayKey = dateKey(today);
    const memos = this.plugin.store.data.memos;

    const todays = memos.filter((memo) => memo.date === todayKey);
    const lastYearKey = `${today.getFullYear() - 1}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const lastMonth = addDays(new Date(today.getFullYear(), today.getMonth() - 1, 1), Math.min(today.getDate(), new Date(today.getFullYear(), today.getMonth(), 0).getDate()) - 1);
    const lastMonthKey = dateKey(lastMonth);

    const section = (title: string, items: MemoRecord[]): void => {
      const card = root.createDiv({ cls: "sd-card sd-review-section" });
      card.createDiv({ cls: "sd-card-title", text: title });
      if (items.length === 0) {
        card.createDiv({ cls: "sd-empty", text: t("这天没有速记。") });
        return;
      }
      for (const memo of items.slice(0, 3)) card.appendChild(this.memoCard(memo));
    };
    section(`${t("每日回顾")} · ${todayKey}`, this.pick(todays, todayKey));
    section(`${t("去年今日")} · ${lastYearKey}`, memos.filter((memo) => memo.date === lastYearKey));
    section(`${t("上月今日")} · ${lastMonthKey}`, memos.filter((memo) => memo.date === lastMonthKey));
  }

  private pick(items: MemoRecord[], seed: string): MemoRecord[] {
    if (items.length <= 3) return items;
    let number = 0;
    for (const char of seed) number = (number * 31 + char.charCodeAt(0)) >>> 0;
    const copy = items.slice();
    for (let index = copy.length - 1; index > 0; index -= 1) {
      number = (number * 1664525 + 1013904223) >>> 0;
      const target = number % (index + 1);
      [copy[index], copy[target]] = [copy[target], copy[index]];
    }
    return copy.slice(0, 3);
  }

  private tokens(text: string): string[] {
    return memoWalkTokens(text);
  }

  private renderWalk(root: HTMLElement): void {
    const memos = this.plugin.store.data.memos;
    if (memos.length === 0) {
      root.createDiv({ cls: "sd-empty", text: t("还没有速记可以漫步。") });
      return;
    }
    const current = memos.find((memo) => memo.id === this.walkId) ?? memos[0];
    const card = root.createDiv({ cls: "sd-card sd-walk" });
    card.createDiv({ cls: "sd-card-sub", text: `${t("漫步")} · ${current.date} ${current.time}` });
    card.appendChild(this.memoCard(current));

    const currentTokens = new Set(this.tokens(current.text));
    const ranked = memos
      .filter((memo) => memo.id !== current.id)
      .map((memo) => ({
        memo,
        score: this.tokens(memo.text).filter((token) => currentTokens.has(token)).length,
      }))
      .sort((a, b) => b.score - a.score);
    const next = ranked[0]?.memo;
    if (next) {
      const shared = ranked[0].score;
      card.createDiv({ cls: "sd-card-sub", text: tf("共同的词：{n} 个", { n: shared }) });
      const button = card.createEl("button", { text: t("继续漫步 →") });
      button.onclick = () => {
        this.walkId = next.id;
        this.render();
      };
    }
    this.walkId = current.id;
  }

  private async openSource(path?: string, line?: number): Promise<void> {
    if (!path) return;
    await this.plugin.app.workspace.openLinkText(path, "", false);
    if (line) {
      const editor = this.plugin.app.workspace.activeEditor?.editor;
      editor?.setCursor({ line: Math.max(0, line - 1), ch: 0 });
    }
  }

  private renderKnowledge(root: HTMLElement, files: TFile[], folder: string): void {
    const query = this.knowledgeQuery.trim().toLowerCase();
    const draft = this.knowledgeSort === "draft";
    const key = this.knowledgeSort === "ctime" ? "ctime" : "mtime";
    const matches = files.filter(file => file.path.slice(folder.length + 1).toLowerCase().includes(query) &&
      (!draft || this.app.metadataCache.getFileCache(file)?.frontmatter?.sediment_status === "draft"));
    matches.sort((a, b) => b.stat[key] - a.stat[key]);
    const tree = knowledgeTree(matches, folder);
    const card = root.createDiv({ cls: "sd-card sd-knowledge sd-library-tree" });
    card.createDiv({ cls: "sd-card-title", text: t("知识沉淀") + " · " + tree.count });
    if (!tree.count) {
      card.createDiv({ cls: "sd-empty", text: query || draft ? t("暂无匹配记录") : t("暂无知识笔记") });
      return;
    }
    const paint = (parent: HTMLElement, node: KnowledgeBranch, path: string) => {
      for (const [name, child] of [...node.children].sort(([a], [b]) => a.localeCompare(b, "zh-CN", { numeric: true }))) {
        const id = path + "/" + name;
        const section = parent.createEl("details", { cls: "sd-folder-branch" });
        const summary = section.createEl("summary");
        summary.createSpan({ text: name });
        summary.createSpan({ cls: "sd-category-count", text: String(child.count) });
        let painted = false;
        const expand = () => {
          if (section.open && !painted) {
            painted = true;
            paint(section.createDiv({ cls: "sd-folder-contents" }), child, id);
          }
        };
        section.open = !!query || draft || this.expandedFolders.has(id);
        expand();
        section.ontoggle = () => {
          if (!query && !draft) {
            if (section.open) this.expandedFolders.add(id);
            else this.expandedFolders.delete(id);
          }
          expand();
        };
      }
      if (!node.files.length) return;
      if (node === tree) parent.createDiv({ cls: "sd-card-sub", text: t("根目录") + " · " + node.files.length });
      const list = parent.createDiv({ cls: "sd-knowledge-list" });
      const more = parent.createEl("button", { text: t("加载更多") });
      let offset = 0;
      const append = () => {
        for (const file of node.files.slice(offset, offset + 20)) {
          const row = list.createDiv({ cls: "sd-knowledge-item" });
          const title = file.basename.replace(/^\d{4}-\d{2}-\d{2}-/, "") || file.basename;
          const button = row.createEl("button", { cls: "sd-knowledge-open", text: title, attr: { title: file.path } });
          button.onclick = () => void openKnowledge(this.app, file.path);
          const tags = frontmatterOf(this.app.metadataCache.getFileCache(file))?.tags;
          const labels = Array.isArray(tags) ? tags.slice(0, 3).map(tag => "#" + String(tag).replace(/^#/, "")) : [];
          row.createDiv({ cls: "sd-knowledge-path", text: [dateKey(new Date(file.stat[key])), ...labels].join(" · ") });
          offset++;
        }
        more.hidden = offset >= node.files.length;
      };
      more.onclick = append;
      append();
    };
    paint(card, tree, folder);
  }

  private renderTags(root: HTMLElement): void {
    const counts = new Map<string, number>();
    for (const memo of this.plugin.store.data.memos) {
      for (const tag of memo.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    const card = root.createDiv({ cls: "sd-card sd-tag-tree" });
    card.createDiv({ cls: "sd-card-title", text: `${t("标签")} · ${tf("{n} 个", { n: counts.size })}` });
    if (counts.size === 0) {
      card.createDiv({ cls: "sd-empty", text: t("还没有标签。") });
      return;
    }
    for (const [tag, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
      const button = card.createEl("button", { cls: "sd-tag-item", text: `#${tag} (${count})` });
      button.onclick = () => {
        this.filter = `#${tag}`;
        this.tab = "all";
        this.render();
      };
    }
  }
}
