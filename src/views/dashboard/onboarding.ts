/** 两张引导卡的可见性判定（纯函数，便于单测回归「引导能关掉」）。 */
import type { SedimentData } from "../../types";

type OnboardingData = Pick<SedimentData, "toolCalls">;

/** 「还没接入 Agent」：以是否发生过 Agent 调用为准。
 *  已有笔记/速记但从未接入时也应给引导，而不是因为 days 非空就永远隐藏。 */
export function isDashboardEmpty(data: OnboardingData): boolean {
  return (data.toolCalls ?? []).length === 0;
}

/**
 * 尚未接入 Agent 且用户没有关闭看板引导时展示看板引导卡。
 * dismissed 只代表「看板引导」这一个开关；设置页那张卡改由 settingsOnboardingDismissed 控制，
 * 两张卡各自可关闭、可恢复，互不连带。
 */
export function shouldShowOnboarding(data: OnboardingData, dismissed: boolean): boolean {
  return !dismissed && isDashboardEmpty(data);
}

/**
 * 设置页「首次使用检查」卡是否展示：只看自己的开关，不看空库状态——
 * 设置页随时可打开，引导内容（目录、备份、待审机制）与库里有没有数据无关。
 */
export function shouldShowSettingsOnboarding(dismissed: boolean): boolean {
  return !dismissed;
}