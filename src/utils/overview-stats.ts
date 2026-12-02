/** 看板概览与图表范围的纯函数口径。
 *  概览始终按贡献分聚合，不随热力图指标切换而漂移；
 *  活跃日不足时图表的缩窗逻辑也用同一判定，供卡片标注真实范围。 */

export interface ContributionSummary {
  /** 区间贡献分合计 */
  total: number;
  /** 贡献分 > 0 的天数 */
  active: number;
  /** 贡献分最高的一天；全为 0 时为 null */
  bestKey: string | null;
  bestValue: number;
  /** 含空天在内的人均（total / 天数） */
  mean: number;
}

export function summarizeContribution(
  keys: string[],
  contributionOf: (key: string) => number
): ContributionSummary {
  let total = 0;
  let active = 0;
  let bestKey: string | null = null;
  let bestValue = 0;
  for (const key of keys) {
    const raw = Number(contributionOf(key));
    const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
    total += value;
    if (value > 0) active += 1;
    if (value > bestValue) {
      bestValue = value;
      bestKey = key;
    }
  }
  return { total, active, bestKey, bestValue, mean: keys.length > 0 ? total / keys.length : 0 };
}

/** 图表缩窗后的天数：活跃日不足时 chartKeys 只保留最近 14 天；未缩窗返回 null。 */
export function narrowedChartDays(chartCount: number, rangeCount: number): number | null {
  if (!Number.isFinite(chartCount) || !Number.isFinite(rangeCount)) return null;
  return chartCount > 0 && chartCount < rangeCount ? chartCount : null;
}
