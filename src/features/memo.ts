import { getTaskRecord, taskVisible } from "../agent/task-state";
import { enabled } from "../modules";
import { Notice, TFile } from "obsidian";
import type { SedimentPlugin } from "../main";
import type { MemoRecord } from "../types";
import { t, tf } from "../i18n";
import { dailyNotePath, dateKey, hhmm, isValidDateKey, parseKey } from "../utils/dates";
import { ensureFolder, ensureParentFolder, normalizeFolder } from "../utils/vault";
import { logError } from "../utils/log-error";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Agent 委派待办：带 to-agent 标签、未转任务、未归档。
 *  待办列表、工坊徽章与本周摘要共用这一口径，避免归档项在各处计数漂移。 */
export function isAgentTodoMemo(memo: Pick<MemoRecord, "tags" | "converted" | "archived">): boolean {
  return memo.tags.includes("to-agent") && !memo.converted && !memo.archived;
}

/** 只匹配独占一行的标题，避免「### 待办」或正文里的「速记」二字被误命中。 */
function headingIndex(content: string, heading: string): number {
  const match = content.match(new RegExp(`^${escapeRegExp(heading)}[ \\t]*$`, "m"));
  return match?.index ?? -1;
}

/** 待办分组：可选父事项名 + 多个子项。父项做分组标题（不带勾选框），子项带勾选框。 */
export interface TodoItems {
  parent?: string;
  items: string[];
}

/** 行首列表符号（`- 设计` / `* 设计` / `+ 设计` / `• 设计`）：每行只剥一次。 */
const BULLET_PREFIX = /^[-*+•]\s+/;
/** 阿拉伯编号 1. / 1) / 1、；小数 3.5 / 1.5 不算编号。 */
const NUMBER_PREFIX = /^\d{1,2}[.、)](?!\d)\s*/;

/** 把待办正文拆成 `父: 1. a 2. b`、`父:` 独占一行、`a | b | c`、`1. a 2. b` 或每行一件。
 *  行首项目符号按列表符号剥掉；`|` / `｜` 是显式拆件符，顿号 / 逗号 / 分号仍算正文。
 *  冒号前的内容若短且后面还有子项，就当作父分组名。 */
export function parseTodoItems(text: string): TodoItems {
  const lines = text
    .split("\n")
    .map((l) => l.trim().replace(BULLET_PREFIX, "").trim())
    .filter(Boolean);
  const splitLine = (line: string): string[] =>
    line
      .split(/[|｜]/)
      .flatMap((part) => {
        // (?!\d) 防止把 3.5 小时 / 1.5 倍 这类小数拆成编号项。
        const numbered = part
          .split(/(?:^|\s)(?:\d{1,2}[.、)](?!\d)\s*)/)
          .map((s) => s.trim())
          .filter(Boolean);
        return numbered.length > 1 ? numbered : [part.replace(NUMBER_PREFIX, "").trim()];
      })
      .filter(Boolean);
  const flat = lines.flatMap(splitLine).filter(Boolean);
  if (flat.length <= 1) return { items: flat };

  // 整体形如「父: 1. a 2. b」→ 拆出父名；父项也可独占一行（「父:」），子项全在下面。
  const first = lines[0];
  // URL 里的冒号不是父子分隔符，避免把「联系 https://a.com: ...」拆出错误父项。
  const colon = /:\/\//.test(first) ? null : first.match(/^([^:：]{1,40})[:：]\s*(.*)$/);
  if (colon) {
    const parent = colon[1].replace(NUMBER_PREFIX, "").replace(BULLET_PREFIX, "").trim();
    const rest = [colon[2], ...lines.slice(1)].flatMap(splitLine).filter(Boolean);
    // 冒号后没内容 = 父项独占一行，下面至少 1 条子项即成立；
    // 冒号后有内容时沿用原规则：至少 2 条才当父子，单条仍是普通任务。
    if (parent && rest.length > (colon[2].trim() ? 1 : 0)) return { parent, items: rest };
  }
  return { items: flat };
}

/** 解析速记框里的待办前缀，支持数字与中文说法：
 *  `#todo [日期] [时间] 内容`
 *  日期：YYYY-MM-DD / MM-DD / 今天 / 明天 / 后天 / 大后天 / 12月1日
 *  时间：15:00 / 下午3点 / 晚上8点 / 早上9点 / 中午12点半 / 3点半
 *  日期时间都可省略（默认今天/不写时间）；内容为空返回 null（按普通速记处理）。 */
export function parseTodoPrefix(text: string): {
  content: string;
  date: string;
  time: string;
  invalidDate?: boolean;
  invalidTime?: boolean;
} | null {
  // 日期/时间只在首行解析，其余行原样保留，支持「#todo 明天 15:00 功能A:」换行再列子项。
  const match = text.match(/^\s*#(?:todo|task)\b[ \t]*([\s\S]*)$/i);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  let rest = (lines.shift() ?? "").trim();
  const now = new Date();
  let date = dateKey(now);
  let time = "";
  let invalidDate = false;
  let invalidTime = false;
  /** 日期解析后回验：非法日期退回今天，并让调用方提示，而不是被 JS 静默归一化。 */
  const useDate = (candidate: string): void => {
    if (isValidDateKey(candidate)) date = candidate;
    else {
      date = dateKey(now);
      invalidDate = true;
    }
  };

  // ---- 日期 ----
  const full = rest.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s*(.*)$/);
  const short = rest.match(/^(\d{1,2})-(\d{1,2})\s*(.*)$/);
  const cnDay = rest.match(/^(\d{1,2})[月/](\d{1,2})[日号]?\s*(.*)$/);
  const relative: Record<string, number> = { 今天: 0, 明日: 1, 明天: 1, 后天: 2, 大后天: 3 };
  const relMatch = rest.match(/^(今天|明日|明天|后天|大后天)\s*(.*)$/);
  if (full) {
    useDate(`${full[1]}-${full[2].padStart(2, "0")}-${full[3].padStart(2, "0")}`);
    rest = full[4].trim();
  } else if (short) {
    let year = now.getFullYear();
    const candidate = `${year}-${short[1].padStart(2, "0")}-${short[2].padStart(2, "0")}`;
    if (isValidDateKey(candidate) && candidate < dateKey(now)) year += 1;
    useDate(`${year}-${short[1].padStart(2, "0")}-${short[2].padStart(2, "0")}`);
    rest = short[3].trim();
  } else if (cnDay) {
    let year = now.getFullYear();
    const candidate = `${year}-${cnDay[1].padStart(2, "0")}-${cnDay[2].padStart(2, "0")}`;
    if (isValidDateKey(candidate) && candidate < dateKey(now)) year += 1;
    useDate(`${year}-${cnDay[1].padStart(2, "0")}-${cnDay[2].padStart(2, "0")}`);
    rest = cnDay[3].trim();
  } else if (relMatch && relative[relMatch[1]] !== undefined) {
    const d = new Date(now);
    d.setDate(d.getDate() + relative[relMatch[1]]);
    date = dateKey(d);
    rest = relMatch[2].trim();
  }

  // ---- 时间 ----
  const timeMatch = rest.match(/^(\d{1,2}):(\d{2})\s*(.*)$/);
  // 下午3点 / 晚上8点 / 早上9点 / 中午12点半 / 3点半 / 3点
  const cnTime = rest.match(/^(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*点(半)?\s*(.*)$/);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      time = `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}`;
    } else {
      invalidTime = true; // 25:99 这类输入不落盘
    }
    rest = timeMatch[3].trim();
  } else if (cnTime) {
    let hour = Number(cnTime[2]);
    const period = cnTime[1] ?? "";
    if (period === "晚上") {
      if (hour < 12) hour += 12;
      else if (hour === 12) hour = 0; // 「晚上12点」= 00:00，不是正午
    } else if (period === "下午") {
      // 「下午12点」= 12:00 正午；只有「晚上12点」才是 00:00。
      if (hour < 12) hour += 12;
    }
    if (period === "凌晨" && hour === 12) hour = 0;
    // 「中午12点」保持 12；「上午/早上」不变；无时段时按原样（用户可自行改）。
    if (hour >= 0 && hour <= 23) {
      const minute = cnTime[3] ? "30" : "00";
      time = `${String(hour).padStart(2, "0")}:${minute}`;
    } else {
      invalidTime = true;
    }
    rest = cnTime[4].trim();
  }

  const content = [rest, ...lines].join("\n").trim();
  if (!content) return null;
  return {
    content, date, time,
    ...(invalidDate ? { invalidDate: true } : {}),
    ...(invalidTime ? { invalidTime: true } : {}),
  };
}

/** flomo 式速记：回车即记，写入当天日记的速记段落。 */
export class MemoManager {
  constructor(private plugin: SedimentPlugin) {}

  private get store() {
    return this.plugin.store;
  }

  async add(
    text: string,
    tags: string[] = [],
    source?: { path: string; line: number },
    options?: { date?: string; path?: string; beforeWrite?: (current: string | null, next: string) => void }
  ): Promise<MemoRecord | null> {
    const clean = text.trim();
    if (!clean) return null;
    const now = new Date();

    // 速记框写 #todo 前缀即自动转成待办，无需切换模式或额外输入框。
    const todo = options?.path || !enabled(this.store.settings, "tasks") ? null : parseTodoPrefix(clean);
    if (todo) {
      if (todo.invalidDate) new Notice(t("日期无效，已按今天处理"));
      if (todo.invalidTime) new Notice(t("时间无效，已忽略"));
      const group = parseTodoItems(todo.content);
      // 一次输入多件事时，一次调用内展开：父项只写一次，子项各自带勾选框。
      // 空 items（如「#todo 1.」）不写入，返回 null 让入口保留输入。
      const added = await this.addTasks(group, todo.date, todo.time);
      if (!added) return null;
      // 返回不入库的回执，让各入口照常清空输入框；速记列表读 store 不受影响。
      return {
        id: `task-${now.getTime().toString(36)}`,
        date: todo.date,
        time: todo.time || hhmm(new Date()),
        text: todo.content,
        tags: ["task"],
        converted: true,
        isTask: true,
      };
    }

    const memo: MemoRecord = {
      id: `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      // 采纳重放按挂起当天归属，避免跨零点采纳把速记记到第二天。
      date: options?.date && isValidDateKey(options.date) ? options.date : dateKey(now),
      time: hhmm(now),
      text: clean,
      tags,
      converted: false,
      ...(source ? { sourcePath: source.path, sourceLine: source.line } : {}),
    };

    // 先落日记再入内存库：反向顺序一旦日记写入失败，用户重试会在列表里多出一条重复记录。
    try {
      memo.vaultPath = options?.path ?? this.dailyNotePath(memo.date);
      await this.appendToDailyNote(memo, memo.vaultPath, options?.beforeWrite);
    } catch (error) {
      if (options?.path) throw error;
      logError(this.plugin.store, "速记写入日记失败", error);
      new Notice(t("速记写入日记失败，已保留输入，请重试"));
      return null;
    }
    this.store.addMemo(memo);
    new Notice(t("速记已记录"));
    return memo;
  }

  private dailyNotePath(date: string): string {
    return dailyNotePath(this.store.settings, parseKey(date));
  }

  /** 自定义标题若漏写 # 则补成二级标题，保证按行精确匹配。 */
  private memoHeading(): string {
    const raw = this.store.settings.memoHeading.trim();
    if (!raw) return "## 速记";
    return /^#{1,6}\s/.test(raw) ? raw : `## ${raw}`;
  }

  /** 手动待办：写到指定日期日记的「## 待办」段落，原生复选框由 TaskManager 扫描。
   *  与 Agent 无关：没有 memoId / sourcePath，不会进「Agent 待办」组。
   *  日记目录里的复选框本来就会被扫，不必加 #task 标签，显示更干净。
   *  有父项时父项带勾选框，子项缩进一级各自带勾选框；无父项则并列。
   *  @param date YYYY-MM-DD；@param time HH:mm（可空，空则只写日期）。 */
  async addTasks(group: TodoItems, date: string, time: string): Promise<boolean> {
    const items = group.items.map((s) => s.trim()).filter(Boolean);
    if (items.length === 0) return false;
    const vault = this.plugin.app.vault;
    const folder = normalizeFolder(this.store.settings.dailyNoteFolder);
    const path = this.dailyNotePath(date);
    try {
      await ensureFolder(vault, folder);
      await ensureParentFolder(vault, path);
      const existing = vault.getAbstractFileByPath(path);
      const file: TFile =
        existing instanceof TFile ? existing : await vault.create(path, `# ${date}\n\n`);
      await vault.process(file, (content) => {
        const stamp = time ? `${time} · ` : "";
        const lines = group.parent
          ? [`- [ ] ${group.parent.trim()}`, ...items.map((s) => `\t- [ ] ${stamp}${s}`)]
          : items.map((s) => `- [ ] ${stamp}${s}`);
        const block = lines.join("\n");
        const heading = "## 待办";
        const index = headingIndex(content, heading);
        let next: string;
        if (index >= 0) {
          // 插到「## 待办」标题下一行（新的在前），与速记段落一致。
          const lineEnd = content.indexOf("\n", index);
          const insertAt = lineEnd >= 0 ? lineEnd + 1 : content.length;
          next = `${content.slice(0, insertAt)}${block}\n${content.slice(insertAt)}`;
        } else {
          next = `${content.trimEnd()}\n\n${heading}\n\n${block}\n`;
        }
        return next;
      });
    } catch (error) {
      // 文件系统写入失败（权限/锁定）不能静默：入口据此保留输入并提示。
      new Notice(tf("待办写入失败：{error}", { error: error instanceof Error ? error.message : String(error) }));
      return false;
    }
    new Notice(t("待办已加入日记"));
    return true;
  }

  /** 单条待办的兼容入口（保留给可能的外部调用）。 */
  async addTask(text: string, date: string, time: string): Promise<boolean> {
    return this.addTasks({ items: [text] }, date, time);
  }

  private async appendToDailyNote(memo: MemoRecord, frozenPath?: string, beforeWrite?: (current: string | null, next: string) => void): Promise<void> {
    const vault = this.plugin.app.vault;
    const path = frozenPath ?? this.dailyNotePath(memo.date);
    await ensureParentFolder(vault, path);
    const existing = vault.getAbstractFileByPath(path);
    const render = (content: string) => {
      const heading = this.memoHeading();
      const callout = `${this.calloutHeader(memo)}\n${memo.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n`;

      const index = headingIndex(content, heading);
      let next: string;
      if (index >= 0) {
        const lineEnd = content.indexOf("\n", index);
        const insertAt = lineEnd >= 0 ? lineEnd + 1 : content.length;
        next = `${content.slice(0, insertAt)}\n${callout}${content.slice(insertAt)}`;
      } else {
        next = `${content.trimEnd()}\n\n${heading}\n\n${callout}`;
      }
      return next;
    };
    if (existing instanceof TFile) {
      await vault.process(existing, (current) => {
        const next = render(current);
        beforeWrite?.(current, next);
        return next;
      });
    } else {
      const next = render(`# ${memo.date}\n\n`);
      beforeWrite?.(null, next);
      await vault.create(path, next);
    }
  }

  private calloutHeader(memo: MemoRecord): string {
    const tagStr = memo.tags.length
      ? ` ${memo.tags.map((tag) => `#${tag.replace(/^#/, "")}`).join(" ")}`
      : "";
    // 行内 id 锚点（Obsidian 注释，阅读视图不可见）：正文被手动改过也能定位。
    return `> [!memo] ${memo.time}${tagStr} %%memo:${memo.id}%%`;
  }

  /**
   * 在日记文本中定位某条速记的 Callout 行区间 [start, end)。
   * 优先按行内 id 锚点匹配；旧数据没有锚点时回退「时间 + 正文首行」双重匹配，
   * 避免误改同一分钟的另一条速记。
   */
  private findCalloutRange(
    lines: string[],
    memo: MemoRecord,
    textOverride?: string
  ): { start: number; end: number } | null {
    const anchor = `%%memo:${memo.id}%%`;
    const rangeAt = (i: number): { start: number; end: number } => {
      let end = i + 1;
      while (end < lines.length && lines[end].startsWith(">")) end += 1;
      return { start: i, end };
    };
    const matches: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith("> [!memo]") && lines[i].includes(anchor)) matches.push(i);
    }
    if (matches.length > 1) return null;
    if (matches.length === 1) return rangeAt(matches[0]);
    const headerPrefix = `> [!memo] ${memo.time}`;
    const memoLines = (textOverride ?? memo.text).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].startsWith(headerPrefix) || /%%memo:[^%]+%%/.test(lines[i])) continue;
      // 回退匹配：比对整个 Callout 块（所有正文行），避免同一分钟多条速记首行相同时误伤相邻条目。
      let match = true;
      for (let j = 0; j < memoLines.length; j += 1) {
        if (lines[i + 1 + j] !== `> ${memoLines[j]}`) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      matches.push(i);
    }
    return matches.length === 1 ? rangeAt(matches[0]) : null;
  }

  /** 把 data.json 里的最新标签同步回日记 Callout（claim/complete/编辑后调用）。 */
  async syncTags(memo: MemoRecord, frozenPath?: string, beforeWrite?: (current: string | null, next: string) => void): Promise<boolean> {
    const file = this.plugin.app.vault.getAbstractFileByPath(frozenPath ?? memo.vaultPath ?? this.dailyNotePath(memo.date));
    if (!(file instanceof TFile)) return false;
    let found = false;
    await this.plugin.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      const range = this.findCalloutRange(lines, memo);
      if (!range) return data; // 日记可能被手动编辑过，找不到就不动
      found = true;
      lines[range.start] = this.calloutHeader(memo);
      const next = lines.join("\n");
      beforeWrite?.(data, next);
      return next;
    });
    return found;
  }

  /** 重写或删除日记里的 Callout。nextText 为 null 表示删除整块。返回是否匹配成功。 */
  private async updateCallout(
    memo: MemoRecord,
    nextText: string | null,
    oldText?: string
  ): Promise<boolean> {
    const file = this.plugin.app.vault.getAbstractFileByPath(this.dailyNotePath(memo.date));
    if (!(file instanceof TFile)) return false;
    let found = false;
    await this.plugin.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      // 先匹配后改：定位失败时原文不动，由调用方提示失配。
      const range = this.findCalloutRange(lines, memo, oldText);
      if (!range) return data;
      found = true;
      if (nextText === null) {
        let start = range.start;
        let end = range.end;
        // 顺带吃掉一个相邻空行，避免删出双空行
        if (lines[start - 1] === "") start -= 1;
        else if (lines[end] === "") end += 1;
        lines.splice(start, end - start);
      } else {
        const body = nextText.split("\n").map((line) => `> ${line}`);
        lines.splice(range.start, range.end - range.start, this.calloutHeader(memo), ...body);
      }
      return lines.join("\n");
    });
    return found;
  }

  /** 编辑速记正文（可选同时改标签），双写同步日记 Callout；失配时明确提示。 */
  async edit(id: string, text: string, tags?: string[]): Promise<MemoRecord | null> {
    const memo = this.store.data.memos.find((item) => item.id === id);
    if (!memo) return null;
    if (this.store.data.agentTasks?.some(task => task.id === id && taskVisible(task, memo))) throw new Error(t("请通过 Agent 任务看板修改任务"));
    const clean = text.trim();
    if (!clean) return null;
    const oldText = memo.text;
    const nextTags = tags
      ? tags.map((tag) => tag.replace(/^#/, "")).filter(Boolean)
      : memo.tags;
    // 先用旧正文/id 锚点定位并改写 Callout，再更新记录。
    const synced = await this.updateCallout({ ...memo, tags: nextTags }, clean, oldText);
    memo.text = clean;
    memo.tags = nextTags;
    this.store.scheduleSave();
    new Notice(synced ? t("速记已更新") : t("未找到日记中对应条目，速记已更新但日记未同步"));
    return memo;
  }

  /** 删除速记：data.json 与日记 Callout 一起移除；失配时尽力按旧文本清理并提示。 */
  async remove(id: string): Promise<boolean> {
    const index = this.store.data.memos.findIndex((item) => item.id === id);
    if (index < 0) return false;
    const memo = this.store.data.memos[index];
    if (this.store.data.agentTasks?.some(task => task.id === id && taskVisible(task, memo))) throw new Error(t("请通过 Agent 任务看板修改任务"));
    const synced = await this.updateCallout(memo, null);
    this.store.data.memos.splice(index, 1);
    this.store.scheduleSave();
    new Notice(synced ? t("速记已删除") : t("未找到日记中对应条目，仅删除了速记记录"));
    return true;
  }

  /** 归档/取消归档：只影响列表与积压统计，日记里的历史记录保留。 */
  setArchived(id: string, archived: boolean): MemoRecord | null {
    const memo = this.store.data.memos.find((item) => item.id === id);
    if (!memo) return null;
    if (archived && taskVisible(getTaskRecord(this.store.data.agentTasks, memo), memo) && this.store.data.agentTasks?.some(task => task.id === id)) throw new Error(t("请通过 Agent 任务看板修改任务"));
    memo.archived = archived;
    this.store.scheduleSave();
    return memo;
  }
}
