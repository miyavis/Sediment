/** 纯本地日期工具，不依赖任何第三方库。 */

import { normalizeFolder } from "./vault";

export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** 严格校验 YYYY-MM-DD；JS 的 Date 会把 2026-02-31 静默归一化，这里直接拒绝。 */
export function isValidDateKey(key: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

export function startOfWeek(d: Date, weekStart: 0 | 1): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  const diff = (r.getDay() - weekStart + 7) % 7;
  r.setDate(r.getDate() - diff);
  return r;
}

export function endOfWeek(d: Date, weekStart: 0 | 1): Date {
  return addDays(startOfWeek(d, weekStart), 6);
}

/** 返回 [start, end] 之间每一天的 key（含两端，从早到晚）。 */
export function eachDay(start: Date, end: Date): string[] {
  const out: string[] = [];
  const s = new Date(start);
  s.setHours(0, 0, 0, 0);
  const e = new Date(end);
  e.setHours(0, 0, 0, 0);
  for (let d = s; d <= e; d = addDays(d, 1)) out.push(dateKey(d));
  return out;
}

/** 最近 n 天的 key，从早到晚。 */
export function lastNDays(n: number, end: Date = new Date()): string[] {
  return Array.from({ length: n }, (_, i) => dateKey(addDays(end, -(n - 1 - i))));
}

/** 把 YYYY / MM / DD 占位符替换成实际日期；M / D 输出不补零的月份与日期。 */
export function formatDailyNoteName(format: string, d: Date): string {
  return format
    .replace(/YYYY/g, String(d.getFullYear()))
    .replace(/MM/g, String(d.getMonth() + 1).padStart(2, "0"))
    .replace(/DD/g, String(d.getDate()).padStart(2, "0"))
    .replace(/M/g, String(d.getMonth() + 1))
    .replace(/D/g, String(d.getDate()));
}

/**
 * 从日记路径反解日期（YYYY-MM-DD）；目录或格式不匹配、日期非法时返回 null。
 * 与 formatDailyNoteName / dailyNotePath 共用同一套占位符，跨午夜归属任务时用。
 */
export function parseDailyNoteDate(path: string, folder: string, format: string): string | null {
  const norm = normalizeFolder(folder);
  const prefix = norm ? `${norm}/` : "";
  if (!path.startsWith(prefix)) return null;
  const name = path.slice(prefix.length).replace(/\.md$/i, "");
  const tokens: Array<"Y" | "M" | "D"> = [];
  let pattern = "^";
  for (let i = 0; i < format.length; ) {
    if (format.startsWith("YYYY", i)) {
      pattern += "(\\d{4})";
      tokens.push("Y");
      i += 4;
    } else if (format.startsWith("MM", i)) {
      pattern += "(\\d{2})";
      tokens.push("M");
      i += 2;
    } else if (format.startsWith("DD", i)) {
      pattern += "(\\d{2})";
      tokens.push("D");
      i += 2;
    } else if (format[i] === "M") {
      pattern += "(\\d{1,2})";
      tokens.push("M");
      i += 1;
    } else if (format[i] === "D") {
      pattern += "(\\d{1,2})";
      tokens.push("D");
      i += 1;
    } else {
      pattern += /[.*+?^${}()|[\]\\]/.test(format[i]) ? `\\${format[i]}` : format[i];
      i += 1;
    }
  }
  pattern += "$";
  const match = new RegExp(pattern).exec(name);
  if (!match) return null;
  let year = -1;
  let month = -1;
  let day = -1;
  tokens.forEach((token, index) => {
    const value = Number(match[index + 1]);
    if (token === "Y") year = value;
    else if (token === "M") month = value;
    else day = value;
  });
  if (tokens.length !== 3 || year < 0 || month < 0 || day < 0) return null;
  const parsed = new Date(year, month - 1, day);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return null;
  return dateKey(parsed);
}

/**
 * 日记笔记的库内路径：目录 + 文件名格式的唯一口径。
 * 门禁校验与实际落盘必须传同一个 date 实例，避免跨午夜竞态。
 */
export function dailyNotePath(
  settings: { dailyNoteFolder: string; dailyNoteFormat: string },
  date: Date
): string {
  const folder = normalizeFolder(settings.dailyNoteFolder);
  const name = formatDailyNoteName(settings.dailyNoteFormat || "YYYY-MM-DD", date);
  return folder ? `${folder}/${name}.md` : `${name}.md`;
}

export function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 把 ISO（UTC）时间按本地时区格式化为 HH:mm，用于展示。 */
export function localHHmm(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : hhmm(d);
}

/** 把 ISO（UTC）时间按本地时区格式化为 YYYY-MM-DD HH:mm[:ss]。 */
export function localStamp(iso: string, withSeconds = false): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const base = `${dateKey(d)} ${hhmm(d)}`;
  return withSeconds ? `${base}:${String(d.getSeconds()).padStart(2, "0")}` : base;
}

/** ISO（UTC）时间的本地日期是否等于给定日期 key。 */
export function isSameLocalDay(iso: string, key: string): boolean {
  const d = new Date(iso);
  return !isNaN(d.getTime()) && dateKey(d) === key;
}
