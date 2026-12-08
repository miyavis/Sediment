import { isActiveDay, type DayRecord } from "../types";
import { addDays, dateKey, parseKey } from "../utils/dates";

/**
 * 「连续」口径的唯一实现：看板徽章、战报导出与 Agent 的 getToday 共用同一套判定。
 * 往回走必须用 addDays（按本地日历减一天），不能用「减 86400000 毫秒」：
 * 夏令时回拨日当天有 25 小时，减 24 小时会停在同一天，把同一天重复计入连续天数。
 */
export function currentActiveStreak(getDay: (key: string) => DayRecord, today: Date = new Date()): number {
  let streak = 0;
  let cursor = new Date(today.getTime());
  if (!isActiveDay(getDay(dateKey(cursor)))) cursor = addDays(cursor, -1);
  while (isActiveDay(getDay(dateKey(cursor))) && streak < 400) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/** 最长连续活跃天数：按 isActiveDay 过滤后看相邻日期，取最长的一段。 */
export function longestActiveStreak(keys: string[], getDay: (key: string) => DayRecord): number {
  const active = keys.filter((key) => isActiveDay(getDay(key))).sort();
  let longest = 0;
  let run = 0;
  let previous = "";
  for (const key of active) {
    run = previous && dateKey(addDays(parseKey(previous), 1)) === key ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = key;
  }
  return longest;
}
