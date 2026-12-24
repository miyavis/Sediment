import { dialogTitle, dialogActions } from "./dialog-layout";
import { App, Component, MarkdownRenderer, Modal, Notice } from "obsidian";
import { t, tf } from "../i18n";
import { confirmAction } from "./confirm-modal";

type DiffType = "same" | "add" | "remove" | "omit";

interface DiffLine {
  type: DiffType;
  oldLine?: string;
  newLine?: string;
  oldIndex?: number;
  newIndex?: number;
  /** omit 行的提示文案 */
  text?: string;
}

/** DP 单元格上限：超过后改用线性降级结果，避免审批弹窗冻结或 OOM。 */
const MAX_DIFF_CELLS = 2_000_000;
/** 单边行数上限：n×m 合法但一边极长（如 200 万行 vs 1 行）时 DP 仍会吃满内存。 */
const MAX_DIFF_DIMENSION = 20_000;
/** 渲染行数上限：变更点前后各保留这些行，其余折叠为省略提示，避免 DOM 逐行创建冻结弹窗。 */
const CONTEXT_LINES = 40;
/** 单侧压入 DiffLine 的硬上限（降级分支）：超出后同样折叠。 */
const MAX_RENDER_LINES = 2_000;

export interface DiffResult {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
  /** 是否做了显示裁剪（省略未变更行）；仅影响渲染行数，不代表差异算错。 */
  truncated: boolean;
  /** 差异过大，已降级为「整段删除 + 整段新增」；与纯裁剪区分，避免误报整段变更。 */
  degraded: boolean;
}

/** 基于 LCS 的逐行差异；先裁掉公共前后缀，超大内容再线性降级。 */
export function computeDiffResult(before: string, after: string): DiffResult {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const lines: DiffLine[] = [];

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ type: "same", oldLine: oldLines[i], newLine: newLines[i], oldIndex: i + 1, newIndex: i + 1 });
  }

  const oldMid = oldLines.slice(prefix, oldEnd + 1);
  const newMid = newLines.slice(prefix, newEnd + 1);
  const n = oldMid.length;
  const m = newMid.length;
  let truncated = false;
  let degraded = false;

  if (n * m > MAX_DIFF_CELLS || n > MAX_DIFF_DIMENSION || m > MAX_DIFF_DIMENSION) {
    truncated = true;
    degraded = true;
    for (let i = 0; i < n; i += 1) {
      lines.push({ type: "remove", oldLine: oldMid[i], oldIndex: prefix + i + 1 });
    }
    for (let j = 0; j < m; j += 1) {
      lines.push({ type: "add", newLine: newMid[j], newIndex: prefix + j + 1 });
    }
  } else if (n > 0 || m > 0) {
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i][j] = oldMid[i] === newMid[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldMid[i] === newMid[j]) {
        lines.push({
          type: "same",
          oldLine: oldMid[i],
          newLine: newMid[j],
          oldIndex: prefix + i + 1,
          newIndex: prefix + j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        lines.push({ type: "remove", oldLine: oldMid[i], oldIndex: prefix + i + 1 });
        i += 1;
      } else {
        lines.push({ type: "add", newLine: newMid[j], newIndex: prefix + j + 1 });
        j += 1;
      }
    }
    while (i < n) {
      lines.push({ type: "remove", oldLine: oldMid[i], oldIndex: prefix + i + 1 });
      i += 1;
    }
    while (j < m) {
      lines.push({ type: "add", newLine: newMid[j], newIndex: prefix + j + 1 });
      j += 1;
    }
  }

  const suffixOld = oldEnd + 1;
  const suffixNew = newEnd + 1;
  const suffixCount = oldLines.length - suffixOld;
  for (let k = 0; k < suffixCount; k += 1) {
    lines.push({
      type: "same",
      oldLine: oldLines[suffixOld + k],
      newLine: newLines[suffixNew + k],
      oldIndex: suffixOld + k + 1,
      newIndex: suffixNew + k + 1,
    });
  }

  // 统一裁剪：前后缀不随内容长度无限增长，降到 DOM 可承受的行数。
  // 只保留第一个/最后一个变更行前后各 CONTEXT_LINES 行，其余折叠为 omit 提示。
  const addedCount = lines.filter(line => line.type === "add").length;
  const removedCount = lines.filter(line => line.type === "remove").length;
  const clipped: DiffLine[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].type !== "same") { clipped.push(lines[i++]); continue; }
    let j = i + 1;
    while (j < lines.length && lines[j].type === "same") j += 1;
    const startKeep = i === 0 ? 0 : CONTEXT_LINES;
    const endKeep = j === lines.length ? 0 : CONTEXT_LINES;
    if (j - i > startKeep + endKeep + CONTEXT_LINES) {
      clipped.push(...lines.slice(i, i + startKeep));
      clipped.push({ type: "omit", text: tf("省略中间 {n} 行", { n: j - i - startKeep - endKeep }) });
      clipped.push(...lines.slice(j - endKeep, j));
      truncated = true;
    } else for (let k = i; k < j; k++) clipped.push(lines[k]);
    i = j;
  }
  // The hard cap applies even when all rows changed; counts remain exact for the computed diff.
  if (clipped.length > MAX_RENDER_LINES) {
    const keep = Math.floor((MAX_RENDER_LINES - 1) / 2);
    return { lines: [...clipped.slice(0, keep), { type: "omit", text: tf("省略中间 {n} 行", { n: clipped.length - keep * 2 }) }, ...clipped.slice(-keep)], truncated: true, degraded, addedCount, removedCount };
  }
  return { lines: clipped, truncated, degraded, addedCount, removedCount };
}

export function computeDiff(before: string, after: string): DiffLine[] {
  return computeDiffResult(before, after).lines;
}

export interface DiffMeta {
  agent?: string;
  tool?: string;
  time?: string;
  hash?: string;
  snapshotId?: string;
}

type ActionCallback = () => void | Promise<void>;

/** 并排 Diff：差异行高亮、双栏滚动联动、可采纳任一侧。 */
export class DiffModal extends Modal {
  private left: HTMLElement | null = null;
  private right: HTMLElement | null = null;
  private grid: HTMLElement | null = null;
  private mode: "diff" | "preview" = "diff";
  private component = new Component();
  private syncing = false;
  private diff: DiffResult | null = null;
  private busy = false;

  constructor(
    app: App,
    private titleText: string,
    private before: string,
    private after: string,
    private onRestore?: ActionCallback,
    private onKeep?: ActionCallback,
    /** 覆盖两个动作按钮的文案（如待审写入场景的「驳回丢弃 / 采纳写入」），不传保持原行为。 */
    private labels?: { restore?: string; keep?: string; leftTitle?: string; rightTitle?: string },
    /** 审批来源：agent/tool/time/hash/snapshot，让审批者知道「在批哪一次写入」。 */
    private meta?: DiffMeta,
    /** 待审预览是否被截断：after 侧超限必须在采纳前明示并二次确认，before 侧只提示。 */
    private truncation?: { before?: boolean; after?: boolean }
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.component.load();
    this.containerEl.addClass("sd-diff-modal-container");
    contentEl.addClass("sd-diff-modal");
    dialogTitle(this, this.titleText);
    if (this.truncation?.after) {
      contentEl.createDiv({
        cls: "sd-diff-truncated",
        text: t("内容超过 256KB，仅预览前 256KB；采纳将落盘完整内容"),
      });
    }
    if (this.truncation?.before) {
      contentEl.createDiv({
        cls: "sd-diff-truncated",
        text: t("左侧内容超过 256KB，仅预览前 256KB"),
      });
    }

    this.diff = computeDiffResult(this.before, this.after);
    const meta = contentEl.createDiv({ cls: "sd-diff-meta" });
    const added = this.diff.addedCount;
    const removed = this.diff.removedCount;
    meta.createSpan({ text: tf("+{n} 行", { n: added }) });
    meta.createSpan({ text: tf("-{n} 行", { n: removed }) });
    if (this.diff.degraded) {
      meta.createSpan({ cls: "sd-diff-truncated", text: t("差异过大，已按整段变更展示") });
    }
    this.renderProvenance(contentEl);

    const modes = contentEl.createDiv({ cls: "sd-diff-modes" });
    for (const mode of ["diff", "preview"] as const) {
      const label = mode === "diff" ? t("差异") : t("渲染预览");
      const button = modes.createEl("button", {
        text: label,
        attr: { "aria-pressed": mode === this.mode ? "true" : "false" },
      });
      if (mode === this.mode) button.addClass("is-active");
      button.onclick = () => {
        if (this.mode === mode) return;
        this.mode = mode;
        modes.querySelectorAll("button").forEach((node) => {
          const active = node === button;
          node.toggleClass("is-active", active);
          node.setAttribute("aria-pressed", active ? "true" : "false");
        });
        this.renderMode();
      };
    }

    this.grid = contentEl.createDiv({ cls: "sd-diff-grid" });
    this.renderMode();

    const actions = dialogActions(contentEl, "sd-diff-actions");
    if (this.onRestore) {
      const restore = actions.createEl("button", {
        text: this.labels?.restore ?? t("回退到写入前"),
      });
      restore.onclick = () => void this.runAction(restore, this.onRestore);
    }
    const keep = actions.createEl("button", {
      cls: "mod-cta",
      text: this.labels?.keep ?? t("保留当前并关闭"),
    });
    keep.onclick = () => void this.runAction(keep, this.onKeep, true);
  }

  /** 动作成功后才关闭：失败保留弹窗并提示，用户不会误以为已经落盘。 */
  private async runAction(button: HTMLButtonElement, action?: ActionCallback, confirmKeep = false): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    button.disabled = true;
    const original = button.textContent;
    button.setText(t("处理中…"));
    try {
      if (confirmKeep && action && this.truncation?.after) {
        // 预览被截断时，弹窗里看到的内容并不等于即将落盘的内容：必须二次确认。
        const ok = await confirmAction(
          this.app,
          t("预览已截断，采纳将落盘完整内容；确认继续？"),
          t("确认采纳")
        );
        if (!ok) {
          button.disabled = false;
          if (original) button.setText(original);
          return;
        }
      }
      await action?.();
      this.close();
    } catch (error) {
      button.disabled = false;
      if (original) button.setText(original);
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      this.busy = false;
    }
  }

  private renderProvenance(root: HTMLElement): void {
    if (!this.meta) return;
    const items: string[] = [];
    if (this.meta.agent) items.push(`${t("来源")}：${this.meta.agent}`);
    if (this.meta.tool) items.push(`${t("工具")}：${this.meta.tool}`);
    if (this.meta.time) items.push(`${t("时间")}：${this.meta.time}`);
    if (this.meta.hash) items.push(`SHA-256：${this.meta.hash.slice(0, 16)}…`);
    if (this.meta.snapshotId) items.push(`${t("快照")}：${this.meta.snapshotId}`);
    if (items.length === 0) return;
    const bar = root.createDiv({ cls: "sd-diff-provenance" });
    bar.setText(items.join(" · "));
    if (this.meta.hash) {
      bar.createEl("button", {
        cls: "sd-diff-copy-hash",
        text: t("复制完整哈希"),
      }).onclick = () => {
        void navigator.clipboard
          .writeText(this.meta?.hash ?? "")
          .then(() => new Notice(t("哈希已复制")))
          .catch(() => new Notice(t("复制失败，请手动选择文本")));
      };
    }
  }

  /** 差异模式逐行高亮；预览模式把两侧 Markdown 渲染成最终排版，便于看效果而非源码。 */
  private renderMode(): void {
    if (!this.grid) return;
    this.grid.empty();
    this.left = null;
    this.right = null;
    if (this.mode === "diff") {
      this.left = this.column(this.grid, this.labels?.leftTitle ?? t("备份版本（修改前）"), "old");
      this.right = this.column(this.grid, this.labels?.rightTitle ?? t("当前版本（磁盘上）"), "new");
      this.renderLines(this.diff?.lines ?? computeDiff(this.before, this.after));
      return;
    }
    const left = this.grid.createDiv({ cls: "sd-diff-column" });
    left.createDiv({ cls: "sd-diff-head", text: this.labels?.leftTitle ?? t("备份版本（修改前）") });
    const right = this.grid.createDiv({ cls: "sd-diff-column" });
    right.createDiv({ cls: "sd-diff-head", text: this.labels?.rightTitle ?? t("当前版本（磁盘上）") });
    const bodies: HTMLElement[] = [];
    for (const [source, target] of [[this.before, left], [this.after, right]] as const) {
      const body = target.createDiv({ cls: "sd-diff-preview" });
      bodies.push(body);
      if (source.trim()) {
        void MarkdownRenderer.render(this.app, source, body, "", this.component);
      } else {
        body.createDiv({ cls: "sd-diff-preview-empty", text: t("（空，新建文件）") });
      }
    }
    // 预览模式也要双栏滚动联动，否则两边看的位置对不上。
    for (const [from, to] of [[bodies[0], bodies[1]], [bodies[1], bodies[0]]] as const) {
      if (!from || !to) continue;
      from.addEventListener("scroll", () => {
        if (this.syncing) return;
        this.syncing = true;
        to.scrollTop = from.scrollTop;
        this.syncing = false;
      });
    }
  }

  private column(grid: HTMLElement, title: string, side: "old" | "new"): HTMLElement {
    const wrapper = grid.createDiv({ cls: "sd-diff-column" });
    wrapper.createDiv({ cls: "sd-diff-head", text: title });
    const body = wrapper.createDiv({
      cls: "sd-diff-body",
      attr: { tabindex: "0", role: "region", "aria-label": title },
    });
    body.addEventListener("scroll", () => {
      if (this.syncing) return;
      this.syncing = true;
      const other = side === "old" ? this.right : this.left;
      if (other) other.scrollTop = body.scrollTop;
      this.syncing = false;
    });
    return body;
  }

  private renderLines(lines: DiffLine[]): void {
    for (const line of lines) {
      if (line.type === "omit") {
        for (const body of [this.left, this.right]) {
          const row = body?.createDiv({ cls: "sd-diff-line is-omit" });
          row?.createSpan({ cls: "sd-diff-ln", text: "…" });
          row?.createSpan({ cls: "sd-diff-text", text: line.text ?? "…" });
        }
        continue;
      }
      const side: Array<"old" | "new"> = line.type === "same" ? ["old", "new"] : [line.type === "remove" ? "old" : "new"];
      for (const target of side) {
        const body = target === "old" ? this.left : this.right;
        if (!body) continue;
        const row = body.createDiv({ cls: `sd-diff-line is-${line.type}` });
        row.createSpan({ cls: "sd-diff-ln", text: String(target === "old" ? line.oldIndex ?? "" : line.newIndex ?? "") });
        row.createSpan({
          cls: "sd-diff-text",
          text: target === "old" ? line.oldLine ?? "" : line.newLine ?? "",
        });
      }
      if (line.type === "remove") {
        const row = this.right?.createDiv({ cls: "sd-diff-line is-placeholder" });
        row?.createSpan({ cls: "sd-diff-ln", text: "" });
        row?.createSpan({ cls: "sd-diff-text", text: "" });
      }
      if (line.type === "add") {
        const row = this.left?.createDiv({ cls: "sd-diff-line is-placeholder" });
        row?.createSpan({ cls: "sd-diff-ln", text: "" });
        row?.createSpan({ cls: "sd-diff-text", text: "" });
      }
    }
  }

  onClose(): void {
    this.component.unload();
    this.contentEl.empty();
  }
}
