/** 空库上手引导的可见性判定（纯函数，便于单测回归「引导能关掉」）。 */
import type { SedimentData } from "../../types";

type OnboardingData = Pick<SedimentData, "days" | "memos" | "toolCalls">;

/** 空库：没有天记录、速记与 Agent 调用。任一有数据即视为已开始使用。 */
export function isDashboardEmpty(data: OnboardingData): boolean {
  return (
    Object.keys(data.days ?? {}).length === 0 &&
    (data.memos ?? []).length === 0 &&
    (data.toolCalls ?? []).length === 0
  );
}

/** 只有「空库」且用户没有关闭引导时才展示上手引导卡。 */
export function shouldShowOnboarding(data: OnboardingData, dismissed: boolean): boolean {
  return !dismissed && isDashboardEmpty(data);
}