/** 变更审查键：每次调用一个可读且唯一的键。
 *  旧口径 `${time}|${path}` 在同毫秒同路径的两次调用上会撞键，审查一次会连带结案另一条；
 *  新口径仅在撞键时于时间段追加 #n，路径段保持原样，旧数据仍可解析。 */
import type { SedimentData, ToolCallRecord } from "../types";

type CallLike = Pick<ToolCallRecord, "time" | "path" | "reviewKey">;

/** 旧版键：`time|path`，用于兼容历史数据与解析。 */
export function legacyReviewKey(call: Pick<ToolCallRecord, "time" | "path">): string {
  return `${call.time}|${call.path}`;
}

/** 调用对应的审查键：新数据读持久化的 reviewKey，旧数据回退到 time|path。 */
export function reviewKeyOf(call: CallLike): string {
  return call.reviewKey || legacyReviewKey(call);
}

/** 为一次新调用分配审查键；同毫秒同路径的后续调用追加 #2、#3…… */
export function allocateReviewKey(call: Pick<ToolCallRecord, "time" | "path">, existing: readonly CallLike[]): string {
  const used = new Set(existing.map(reviewKeyOf));
  const base = legacyReviewKey(call);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${call.time}#${n}|${call.path}`)) n += 1;
  return `${call.time}#${n}|${call.path}`;
}

/** 解析审查键：时间与路径；#n 是撞键序号，从时间段剥离。 */
export function parseReviewKey(key: string): { time: string; path: string } {
  const sep = key.indexOf("|");
  const rawTime = sep >= 0 ? key.slice(0, sep) : key;
  return { time: rawTime.replace(/#\d+$/, ""), path: sep >= 0 ? key.slice(sep + 1) : "" };
}

/** 给旧调用补写 reviewKey（按存储顺序，新→旧，先到者保留原键）。
 *  返回补写条数；已迁移过返回 0，可重复执行。 */
export function migrateReviewKeys(data: Pick<SedimentData, "toolCalls">): number {
  const calls = data.toolCalls ?? [];
  const seen: CallLike[] = [];
  let changed = 0;
  for (const call of calls) {
    if (!call.reviewKey) {
      call.reviewKey = allocateReviewKey(call, seen);
      changed += 1;
    }
    seen.push(call);
  }
  return changed;
}
