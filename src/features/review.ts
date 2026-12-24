import type { Store } from "../data/store";
import { addDays, dateKey, eachDay, endOfWeek, startOfWeek } from "../utils/dates";
import { t, tf } from "../i18n";

/** Agent 周复盘：围绕「写入—待审—采纳/驳回」闭环，而不是人类写作产出。
 *  数据来自 toolCalls / writeDecisions / pendingWrites / days.aiWordsAdded。 */
export function buildWeeklyReview(store: Store, anchor: Date, canRead: (path: string) => boolean = () => true): string {
  const weekStart = store.settings.weekStart;
  const start = startOfWeek(anchor, weekStart);
  const end = endOfWeek(anchor, weekStart);
  const keys = eachDay(start, end);
  const prevKeys = eachDay(addDays(start, -7), addDays(end, -7));

  const calls = (store.data.toolCalls ?? []).filter(call => canRead(call.path));
  const decisions = (store.data.writeDecisions ?? []).filter(decision => canRead(decision.path));
  const pending = (store.data.pendingWrites ?? []).filter((p) => !p.stale && canRead(p.path));

  const inWeek = <T extends { time?: string }>(items: T[], days: string[]): T[] =>
    items.filter((x) => x.time && days.includes(dateKey(new Date(x.time))));
  const callsNow = inWeek(calls, keys);
  const callsPrev = inWeek(calls, prevKeys);
  const decNow = inWeek(decisions, keys);
  const decPrev = inWeek(decisions, prevKeys);

  const countDecision = (items: typeof decisions, kind: string): number =>
    items.filter((d) => d.decision === kind).length;
  const approved = countDecision(decNow, "approved");
  const rejected = countDecision(decNow, "rejected") + countDecision(decNow, "stale");
  const approvedPrev = countDecision(decPrev, "approved");
  const rejectedPrev = countDecision(decPrev, "rejected") + countDecision(decPrev, "stale");

  const aiWords = (days: string[]): number =>
    days.reduce((sum, day) => sum + (Number(store.getDay(day).aiWordsAdded) || 0), 0);
  const aiNow = aiWords(keys);
  const aiPrev = aiWords(prevKeys);
  const activeDays = keys.filter((day) => callsNow.some((c) => c.time && dateKey(new Date(c.time)) === day)).length;
  const prevActive = prevKeys.filter((day) => callsPrev.some((c) => c.time && dateKey(new Date(c.time)) === day)).length;

  // 调用最多的一天
  const perDay = keys.map((day) => ({
    day,
    calls: callsNow.filter((c) => c.time && dateKey(new Date(c.time)) === day).length,
  }));
  const busiest = perDay.reduce((a, b) => (b.calls > a.calls ? b : a), perDay[0] ?? { day: keys[0], calls: 0 });

  const lines: string[] = [];
  lines.push(`# ${tf("工作复盘 {start} ~ {end}", { start: dateKey(start), end: dateKey(end) })}`);
  lines.push("");

  // 1. 线索
  lines.push(`## ${t("值得回看")}`);
  lines.push("");
  const clues: string[] = [];
  if (busiest.calls > 0) {
    clues.push(tf("调用最多的一天是 {day}（{n} 次）。", { day: busiest.day, n: busiest.calls }));
  }
  if (rejected > 0 && approved > 0) {
    clues.push(tf("驳回 {r} 次 / 采纳 {a} 次，可回看驳回原因。", { r: rejected, a: approved }));
  }
  if (pending.length > 0) {
    clues.push(tf("还有 {n} 条待审写入未处理。", { n: pending.length }));
  }
  if (clues.length === 0) clues.push(t("本期没有 Agent 写入记录。"));
  for (const clue of clues) lines.push(`- ${clue}`);
  lines.push("");

  // 2. 成果：按 agent 聚合调用
  lines.push(`## ${t("本期成果")}`);
  lines.push("");
  const byAgent = new Map<string, number>();
  for (const call of callsNow) {
    const agent = call.agent || t("未署名客户端");
    byAgent.set(agent, (byAgent.get(agent) ?? 0) + 1);
  }
  if (byAgent.size === 0) {
    lines.push(t("_本期没有 Agent 调用。_"));
  } else {
    for (const [agent, n] of [...byAgent.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`- ${agent}：${tf("{n} 次调用", { n })}`);
    }
  }
  lines.push("");

  // 3. 未完成事项：待审写入
  lines.push(`## ${t("未完成事项")}`);
  lines.push("");
  if (pending.length === 0) {
    lines.push(t("_没有待审写入。_"));
  } else {
    for (const p of pending) lines.push(`- [ ] ${p.path}（${p.tool}）`);
  }
  lines.push("");

  // 4. 思考与行动（保留人工填写区）
  lines.push(`## ${t("我的认识")}`);
  lines.push("");
  lines.push(t("_在这里写下本期复盘。_"));
  lines.push("");
  lines.push(`## ${t("下一步行动")}`);
  lines.push("");
  lines.push("- [ ] ");
  lines.push("");

  // 5. 本期总览
  const rows: Array<[string, number, number]> = [
    [t("Agent 调用"), callsNow.length, callsPrev.length],
    [t("AI 写入字数"), aiNow, aiPrev],
    [t("采纳"), approved, approvedPrev],
    [t("驳回"), rejected, rejectedPrev],
  ];
  lines.push(`## ${t("本期总览")}`);
  lines.push("");
  lines.push(`| ${t("指标")} | ${t("本期")} | ${t("上期")} | ${t("变化")} |`);
  lines.push("| --- | ---: | ---: | ---: |");
  for (const [label, current, previous] of rows) {
    const diff = current - previous;
    const pct = previous > 0 ? ` (${diff >= 0 ? "+" : ""}${Math.round((diff / previous) * 100)}%)` : "";
    lines.push(`| ${label} | ${current} | ${previous} | ${diff >= 0 ? "+" : ""}${diff}${pct} |`);
  }
  lines.push(`| ${t("活跃天数")} | ${activeDays} | ${prevActive} | ${activeDays - prevActive >= 0 ? "+" : ""}${activeDays - prevActive} |`);
  lines.push("");

  // 6. 每日明细
  lines.push(`## ${t("每日明细")}`);
  lines.push("");
  lines.push(`| ${t("日期")} | ${t("调用")} | ${t("AI 字")} | ${t("采纳")} | ${t("驳回")} |`);
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const day of keys) {
    const dayCalls = callsNow.filter((c) => c.time && dateKey(new Date(c.time)) === day).length;
    const dayDec = decNow.filter((d) => d.time && dateKey(new Date(d.time)) === day);
    lines.push(
      `| ${day} | ${dayCalls} | ${store.getDay(day).aiWordsAdded ?? 0} | ${countDecision(dayDec, "approved")} | ${countDecision(dayDec, "rejected") + countDecision(dayDec, "stale")} |`
    );
  }
  lines.push("");

  lines.push(`> ${t("口径：以上为 Agent 写入与审批活动，人类写作统计不计入本复盘。")}`);
  // 调用/审批流水各保留 500 条；达到上限后周内计数可能少算，明确告知而不是静默。
  if (calls.length >= 500 || decisions.length >= 500) {
    lines.push(`> ${t("调用/审批流水仅保留最近 500 条，更早记录可能未计入。")}`);
  }
  return lines.join("\n");
}
