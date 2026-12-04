/** 空库上手引导的可见性判定（纯函数，便于单测回归「引导能关掉」）。 */
import type { SedimentData } from "../../types";

type OnboardingData = Pick<SedimentData, "toolCalls">;

/** 「还没接入 Agent」：以是否发生过 Agent 调用为准。
 *  已有笔记/速记但从未接入时也应给引导，而不是因为 days 非空就永远隐藏。 */
export function isDashboardEmpty(data: OnboardingData): boolean {
  return (data.toolCalls ?? []).length === 0;
}

/** 尚未接入 Agent 且用户没有关闭引导时展示上手引导卡。 */
export function shouldShowOnboarding(data: OnboardingData, dismissed: boolean): boolean {
  return !dismissed && isDashboardEmpty(data);
}