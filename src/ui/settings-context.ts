import type { App } from "obsidian";
import type { SedimentPlugin } from "../main";
import type { SedimentSettings } from "../types";

/** 设置页分区模块共享的最小上下文，避免各模块直接依赖整张设置页类。 */
export interface SettingsSectionContext {
  app: App;
  plugin: SedimentPlugin;
  containerEl: HTMLElement;
  settings: SedimentSettings;
  save: () => void;
  /** 重绘整张设置页（分区内切换模式/刷新列表时使用）。 */
  rerender: () => void;
  /** 统计权重输入的防抖定时器集合，设置页隐藏时由主类统一清理。 */
  weightTimers: Set<number>;
}
