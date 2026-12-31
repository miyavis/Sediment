import { ApiError } from "../agent/errors";
import { getTaskRecord, taskVisible, type TaskState } from "../agent/task-state";
import { taskMarkdownLines } from "./task-markdown";
import { verificationItems, type KnowledgeCheck } from "./knowledge-task-links";
import { TFile } from "obsidian";
import { t } from "../i18n";
import type { SedimentPlugin } from "../main";
import { dailyNotePath, dateKey } from "../utils/dates";
import { ensureFolder, ensureParentFolder, normalizeFolder } from "../utils/vault";

export interface TaskItem {
  path: string;
  line: number;
  text: string;
  date: string;
  checked: boolean;
  /** 缩进层级：0=顶层，1=子项（父项下挂），2=更深。用于前端分层展示。 */
  depth: number;
  /** 路径中没有日期（如项目笔记里的 #task）：不按文件创建时间制造假逾期。 */
  undated?: boolean;
  /** Agent 任务：来源复选框与速记 id */
  sourcePath?: string;
  sourceLine?: number;
  memoId?: string;
  taskState?: TaskState;
  taskRevision?: number;
  taskOwner?: string;
  taskResult?: string;
  leaseExpired?: boolean;
}

/** 待办读源的访问约束：Agent 调用面传入谓词过滤越权路径，人用 UI 不传即不过滤。 */
export interface TaskReadOptions {
  accessible?: (path: string) => boolean;
  /** 注入"今天"口径，供 snapshot 与门禁校验使用同一时刻 */
  date?: Date;
  path?: string;
  beforeWrite?: (current: string | null, next: string) => void;
}

const CHECKBOX = /^(\s*[-*+]\s+)\[([ xX])\]\s+(.*)$/;
/** 非日记笔记里的复选框默认不算待办；写 #task / #todo 才显式纳入。 */
const TASK_TAG = /(^|\s)#(task|todo)\b/i;
/** 模板里的“检查清单/完成标准”是占位内容，永远不当成待办。 */
const TEMPLATE_FOLDER = /(^|\/)[Tt]emplates\//;

/** 只按列表符号之前的缩进算层级；符号后的空格不属于缩进。 */
function checkboxDepth(prefix: string): number {
  const indent = prefix.replace(/[-*+]\s+$/, "");
  return Math.floor(
    [...indent].reduce((n, ch) => n + (ch === "\t" ? 4 : 1), 0) / 4
  );
}

function inFolder(path: string, folder: string): boolean {
  if (!folder) return /^[^/]*\d{4}-\d{2}-\d{2}[^/]*\.md$/.test(path);
  return path === folder || path.startsWith(`${folder}/`);
}

/** 把一行复选框置为已勾选（供落盘与待审预览共用，避免两份实现漂移）。 */
export function toggleCheckboxLine(line: string): string {
  return line.replace(CHECKBOX, (_full, prefix: string, _state: string, text: string) => `${prefix}[x] ${text}`);
}

export interface CheckboxLine {
  /** 1 起始行号 */
  line: number;
  /** Tab 或每 4 个空格一级 */
  depth: number;
  checked: boolean;
  text: string;
}

/** 解析正文里所有复选框行，供父子任务自动完成判定复用。 */
export function scanCheckboxLines(data: string): CheckboxLine[] {
  const result: CheckboxLine[] = [];
  data.split("\n").forEach((raw, index) => {
    const match = raw.match(CHECKBOX);
    if (!match) return;
    const depth = checkboxDepth(match[1]);
    result.push({
      line: index + 1,
      depth,
      checked: match[2].toLowerCase() === "x",
      text: match[3].trim(),
    });
  });
  return result;
}

/** 向前找最近的、缩进更浅的复选框行作为父项；同级兄弟不阻断，直到遇到更浅层级。 */
export function parentCheckboxLine(boxes: CheckboxLine[], childLine: number): number | null {
  const childIndex = boxes.findIndex((item) => item.line === childLine);
  if (childIndex < 0) return null;
  for (let index = childIndex - 1; index >= 0; index -= 1) {
    if (boxes[index].depth < boxes[childIndex].depth) return boxes[index].line;
  }
  return null;
}

/** 扫描 vault 里的 Obsidian 原生待办，不另存一份数据。 */
export class TaskManager {
  /** 按路径 + mtime 缓存扫描结果：同一页签多次 list/listGrouped 不再重复 cachedRead。 */
  private scanCache = new Map<string, { mtime: number; size: number; items: TaskItem[] }>();

  constructor(private plugin: SedimentPlugin) {}

  /** 文件变更后失效单条缓存；无路径时清空。 */
  invalidate(path?: string): void {
    if (path) this.scanCache.delete(path);
    else this.scanCache.clear();
  }

  /** 先用 metadataCache 过滤非日记笔记，命中 #task/#todo 标签才读正文。 */
  private mayContainTasks(path: string, dailyFolder: string): boolean {
    if (inFolder(path, dailyFolder)) return true;
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;
    const metadata = this.plugin.app.metadataCache as
      | { getFileCache?: (file: TFile) => { tags?: Array<{ tag?: string }>; frontmatter?: { tags?: unknown } } | null }
      | undefined;
    const cache = metadata?.getFileCache?.(file);
    if (!metadata?.getFileCache || !cache) return true; // 元数据不可用/未就绪时宁可多读，不漏任务。
    const tags = [
      ...(cache.tags ?? []).map((item) => String(item.tag ?? "")),
      ...(Array.isArray(cache.frontmatter?.tags) ? cache.frontmatter.tags.map(String) : []),
    ];
    return tags.some((tag) => TASK_TAG.test(tag.startsWith("#") ? tag : `#${tag}`));
  }

  private dateOf(file: TFile): { date: string; undated: boolean } {
    // 只认文件名里的日期：文件夹名带日期（如「2026-11-01 项目」）不代表笔记属于那天，
    // 否则目录里的 #task 会被误判成逾期。
    const match = file.basename.match(/(\d{4}-\d{2}-\d{2})/);
    if (match) return { date: match[1], undated: false };
    // 没有日期的笔记（项目笔记里的 #task）不按创建时间算「逾期」，进入「未安排」组。
    return { date: dateKey(new Date(file.stat.ctime)), undated: true };
  }

  /** 日记目录是默认任务源；其它笔记只有显式写 #task / #todo 才扫描。 */
  private isTaskSource(path: string, text: string, dailyFolder: string): boolean {
    if (TEMPLATE_FOLDER.test(path)) return false;
    return inFolder(path, dailyFolder) || TASK_TAG.test(text);
  }

  /** 速记委派的 Agent 任务（不读库）。 */
  private agentTasks(): TaskItem[] {
    return this.plugin.store.data.memos
      .filter(memo => taskVisible(getTaskRecord(this.plugin.store.data.agentTasks, memo), memo))
      .map((memo) => {
        const rec = getTaskRecord(this.plugin.store.data.agentTasks, memo)!;
        return ({
        path: "",
        line: 0,
        text: memo.text,
        date: memo.date,
        checked: false,
        depth: 0,
        sourcePath: memo.sourcePath,
        sourceLine: memo.sourceLine,
        memoId: memo.id,
        taskState: rec.state, taskRevision: rec.revision, taskOwner: rec.lease?.owner, taskResult: rec.artifact?.path,
        leaseExpired: !!rec.lease && rec.lease.expiresAt <= Date.now(),
      }); });
  }

  /** 单次全库扫描：拿到所有原生复选框，后续按作用域分组，避免同一页签重复读库。 */
  private async scanFileTasks(opts: TaskReadOptions): Promise<TaskItem[]> {
    const dailyFolder = normalizeFolder(this.plugin.store.settings.dailyNoteFolder);
    const files = this.plugin.app.vault
      .getMarkdownFiles()
      .filter((file) => !opts.accessible || opts.accessible(file.path));
    // 首次扫描要逐文件 cachedRead；并发上限 8，避免大库串行等待，也避免一次打开过多句柄。
    const results: TaskItem[][] = Array.from({ length: files.length }, () => []);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= files.length) return;
        results[index] = await this.scanOneFile(files[index], dailyFolder);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
    const result = results.flat();
    // 同一文件 + 行号只保留一条：元数据缓存滞后或同一文件被重复列举时，
    // 看板会出现两条一模一样的任务（都显示同一个 L 行号）。
    const seen = new Set<string>();
    return result.filter((item) => {
      const key = `${item.path}:${item.line}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** 单文件扫描：命中 mtime+size 缓存直接返回，否则读取并更新缓存。 */
  private async scanOneFile(file: TFile, dailyFolder: string): Promise<TaskItem[]> {
    const cacheEntry = this.scanCache.get(file.path);
    if (cacheEntry && cacheEntry.mtime === file.stat.mtime && cacheEntry.size === file.stat.size) {
      return cacheEntry.items;
    }
    if (!this.mayContainTasks(file.path, dailyFolder)) {
      this.scanCache.delete(file.path);
      return [];
    }
    const text = await this.plugin.app.vault.cachedRead(file);
    if (!this.isTaskSource(file.path, text, dailyFolder)) {
      this.scanCache.delete(file.path);
      return [];
    }
    const { date, undated } = this.dateOf(file);
    const items: TaskItem[] = [];
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const match = lines[index].match(CHECKBOX);
      if (!match) continue;
      // 缩进层级：Tab 或每 4 个空格算一级（Obsidian 原生列表缩进）。
      const depth = checkboxDepth(match[1]);
      items.push({
        path: file.path,
        line: index + 1,
        text: match[3].trim(),
        date,
        undated,
        checked: match[2].toLowerCase() === "x",
        depth,
      });
    }
    this.scanCache.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, items });
    return items;
  }

  /** 今日/遗留/未来/未安排/Agent 五组一次扫描完成（今日页渲染专用）。
   *  今日组在数据层过滤已完成项，调用方不必各自再 filter。 */
  async listGrouped(opts: TaskReadOptions = {}): Promise<{
    today: TaskItem[];
    overdue: TaskItem[];
    future: TaskItem[];
    unscheduled: TaskItem[];
    agent: TaskItem[];
  }> {
    const all = await this.scanFileTasks(opts);
    const today = dateKey(new Date());
    return {
      today: all.filter((task) => !task.checked && !task.undated && task.date === today),
      overdue: all.filter((task) => !task.checked && !task.undated && task.date < today),
      // 未来待办（如「12-01 15:00 做某事」）也提前可见，不再要等到那天才出现。
      future: all.filter((task) => !task.checked && !task.undated && task.date > today),
      // 项目笔记里写 #task 但没有日期的任务：既不是逾期也不是未来。
      unscheduled: all.filter((task) => !task.checked && task.undated),
      agent: this.agentTasks(),
    };
  }

  async list(scope: "today" | "overdue" | "all" | "agent" = "all", opts: TaskReadOptions = {}): Promise<TaskItem[]> {
    if (scope === "agent") return this.agentTasks();
    const all = await this.scanFileTasks(opts);
    const today = dateKey(opts.date ?? new Date());
    // 与 listGrouped 同口径：无日期笔记（#task 项目笔记）不算今日/逾期。
    if (scope === "today") return all.filter((task) => !task.checked && !task.undated && task.date === today);
    if (scope === "overdue") return all.filter((task) => !task.checked && !task.undated && task.date < today);
    return all;
  }

  /**
   * 勾选待办。expectedText 来自扫描结果：落盘前复验该行，避免行号漂移勾错行/假成功。
   * 子项全部完成时，同一 vault.process 内自动勾选父项；返回父项行号供 UI 就地更新。
   */
  async complete(path: string, line: number, expectedText?: string, beforeWrite?: (current: string, next: string) => void): Promise<{ parentLines: number[] }> {
    if (!Number.isInteger(line) || line < 1) throw new Error(t("行号必须为正整数"));
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`笔记不存在：${path}`);
    const parentLines: number[] = [];
    await this.plugin.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      const index = line - 1;
      if (index < 0 || index >= lines.length) throw new Error(`行号超出范围：${line}`);
      const target = lines[index];
      if (!CHECKBOX.test(target)) throw new Error(t("该行已不是待办，请刷新后重试"));
      if (expectedText !== undefined && target.match(CHECKBOX)![3].trim() !== expectedText.trim()) {
        // 返回原文：vault.process 不会写盘，调用方据此提示用户刷新。
        throw new Error(t("列表已变化，请刷新后重试"));
      }
      lines[index] = toggleCheckboxLine(target);

      const boxes = scanCheckboxLines(data);
      const checked = new Map(boxes.map((item) => [item.line, item.checked] as const));
      checked.set(line, true);
      let currentLine = line;
      // 自底向上逐级回溯：子项全完成时勾父项，父项全完成时继续勾祖父项。
      for (;;) {
        const parentNo = parentCheckboxLine(boxes, currentLine);
        if (parentNo === null) break;
        const parentIndex = boxes.findIndex((item) => item.line === parentNo);
        const parentDepth = boxes[parentIndex].depth;
        const children: CheckboxLine[] = [];
        for (let i = parentIndex + 1; i < boxes.length; i += 1) {
          if (boxes[i].depth <= parentDepth) break;
          children.push(boxes[i]);
        }
        const allDone = children.length > 0 && children.every(
          (item) => item.line === currentLine || checked.get(item.line) === true
        );
        if (!allDone) break;
        if (!checked.get(parentNo)) {
          lines[parentNo - 1] = toggleCheckboxLine(lines[parentNo - 1]);
          parentLines.push(parentNo);
        }
        checked.set(parentNo, true);
        currentLine = parentNo;
      }
      const next = lines.join("\n");
      beforeWrite?.(data, next);
      return next;
    });
    return { parentLines };
  }

  private knowledgeSource(path: string): boolean {
    const base = normalizeFolder(this.plugin.store.settings.knowledgeFolder);
    return !!base && path.startsWith(base + "/") && path.toLowerCase().endsWith(".md") && !TEMPLATE_FOLDER.test(path);
  }

  /** Only read the deliberately opened note. Never mix knowledge headings into list()/today. */
  async knowledgeChecks(path: string): Promise<KnowledgeCheck[]> {
    if (!this.knowledgeSource(path)) return [];
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? verificationItems(await this.plugin.app.vault.read(file)) : [];
  }

  async delegationTarget(path: string, line: number, verificationOnly = false): Promise<KnowledgeCheck | undefined> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || TEMPLATE_FOLDER.test(path)) return undefined;
    // Never use the list cache for a write target: cached line numbers/text may be stale.
    const content = await this.plugin.app.vault.read(file);
    const knowledgeCheck = this.knowledgeSource(path) && verificationItems(content).find(item => item.line === line);
    if (verificationOnly && !knowledgeCheck) return undefined;
    const lines = [...taskMarkdownLines(content)];
    const daily = normalizeFolder(this.plugin.store.settings.dailyNoteFolder);
    if (!knowledgeCheck && !inFolder(path, daily) && !lines.some(item => TASK_TAG.test(item.line))) return undefined;
    const boxes = lines.flatMap(item => {
      const match = item.line.match(CHECKBOX);
      return match ? [{ line: item.number, text: match[3].trim(), checked: match[2] !== " " }] : [];
    });
    const target = boxes.find(item => item.line === line && !item.checked);
    if (!target || !target.text || boxes.some(other => other.line !== line && other.text === target.text)) return undefined;
    return target;
  }

  assertUndelegated(path: string, text: string, pendingId?: string): void {
    const { memos, agentTasks, pendingWrites } = this.plugin.store.data;
    const exists = memos.some(memo => {
      if (memo.archived || memo.sourcePath !== path || memo.text !== text) return false;
      const record = getTaskRecord(agentTasks, memo);
      return !!record && record.state !== "cancelled";
    });
    const held = pendingWrites.some(p => p.tool === "delegate_task" && p.id !== pendingId && !p.stale
      && p.request.args.sourcePath === path && p.request.args.text === text);
    if (exists || held) throw new ApiError("TASK_CONFLICT", t("已委派 Agent"), 409);
  }

  /** 把一条待办委派成 Agent 任务（写入当天日记的速记段落）。
   *  date 为挂起时固化的日期键（YYYY-MM-DD）：跨零点采纳仍写回挂起那天的日记。 */
  async delegate(path: string, line: number, date?: string, options?: { path?: string; expectedText?: string; beforeWrite?: (current: string | null, next: string) => void }): Promise<string> {
    const task = await this.delegationTarget(path, line, options?.expectedText !== undefined);
    if (!task) throw new Error(`找不到待办：${path}:${line}`);
    if (options?.expectedText !== undefined && task.text !== options.expectedText) throw new Error(t("列表已变化，请刷新后重试"));
    this.assertUndelegated(path, task.text);
    const memo = await this.plugin.memos.add(task.text, ["to-agent"], {
      path,
      line: task.line,
    }, date || options ? { date, ...options } : undefined);
    if (!memo) throw new Error("创建 Agent 任务失败");
    return memo.id;
  }

  /** 按需把遗留待办写入当天日记，不默认执行。 */
  async snapshot(opts: TaskReadOptions = {}): Promise<number> {
    const overdue = (await this.list("overdue", opts)).filter((item) => !item.checked);
    if (overdue.length === 0) return 0;

    // 落盘路径走 dailyNotePath 统一口径；调用方传同一 date 实例即可与门禁校验一致。
    const settings = this.plugin.store.settings;
    const folder = normalizeFolder(settings.dailyNoteFolder);
    const date = opts.date ?? new Date();
    const today = dateKey(date);
    const path = opts.path ?? dailyNotePath(settings, date);
    await ensureFolder(this.plugin.app.vault, folder);
    // dailyNoteFormat 可能含 `/`，父目录不止 dailyNoteFolder 一层。
    await ensureParentFolder(this.plugin.app.vault, path);
    const existing = this.plugin.app.vault.getAbstractFileByPath(path);
    const grouped = new Map<string, string[]>();
    for (const task of overdue) {
      const group = grouped.get(task.date) ?? [];
      group.push(`- [ ] ${task.text}（来自 \`${task.path}\`）`);
      grouped.set(task.date, group);
    }
    const lines = [`## 遗留待办 · ${today}`, ""];
    for (const [date, items] of grouped) {
      lines.push(`### ${date}`, ...items, "");
    }
    const render = (data: string) => `${data.trimEnd()}\n\n${lines.join("\n")}`;
    if (existing instanceof TFile) await this.plugin.app.vault.process(existing, data => {
      const next = render(data); opts.beforeWrite?.(data, next); return next;
    });
    else { const next = render(`# ${today}\n\n`); opts.beforeWrite?.(null, next); await this.plugin.app.vault.create(path, next); }
    return overdue.length;
  }
}
