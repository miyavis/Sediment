/** 审计归档的纯函数：保留上限清洗、按月分组、JSONL 序列化。
 *  被保留上限挤出的审计记录先归档再清理，审计链不因「时间线只留最近 N 条」而断。 */

/** 各类审计记录的默认保留量（与 DEFAULT_SETTINGS 一致，供非法值回退）。 */
export const RETENTION_DEFAULTS = { calls: 500, snapshots: 200, memos: 2000 } as const;

/** 保留上限的硬顶：防止手改配置把 data.json 撑爆。 */
export const RETENTION_MAX = 20000;

/** 保留上限清洗：非正数/非法值回退默认，超硬顶截断。 */
export function clampRetention(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(1, Math.floor(n)), RETENTION_MAX);
}

/** ISO 时间的年月（YYYY-MM）；解析不出（脏数据/空串）归入 unknown，不丢记录。 */
export function archiveMonthOf(time: string): string {
  const match = /^(\d{4}-\d{2})/.exec(typeof time === "string" ? time.trim() : "");
  return match ? match[1] : "unknown";
}

/** 归档文件路径：{folder}/{kind}-{YYYY-MM}.jsonl；folder 为空串时落在库根。 */
export function archiveFilePath(folder: string, kind: string, month: string): string {
  const name = `${kind}-${archiveMonthOf(month)}.jsonl`;
  return folder ? `${folder}/${name}` : name;
}

/** 按 record.time 的年月分组，保持原顺序；无 time 字段归入 unknown。 */
export function partitionByMonth<T extends { time?: string }>(records: readonly T[]): Map<string, T[]> {
  const byMonth = new Map<string, T[]>();
  for (const record of records) {
    const month = archiveMonthOf(record?.time ?? "");
    const list = byMonth.get(month) ?? [];
    list.push(record);
    byMonth.set(month, list);
  }
  return byMonth;
}

/** 序列化为 JSONL（每行一个 JSON，末尾带换行）；空数组返回空串，调用方跳过写入。 */
export function toJsonl(records: readonly unknown[]): string {
  if (records.length === 0) return "";
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}
