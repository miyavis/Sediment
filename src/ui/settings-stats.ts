/** 设置页「统计」分区：贡献权重与封顶。 */
import { Setting } from "obsidian";
import { t } from "../i18n";
import type { SettingsSectionContext } from "./settings-context";

export function renderStatsSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  const recompute = () => {
    ctx.plugin.store.recomputeContributions();
    ctx.plugin.refreshViews();
  };
  const numberSetting = (
    name: string,
    desc: string,
    key:
      | "contributionDailyCap"
      | "wordsPerWriteCap"
      | "weightNotesCreated"
      | "weightEdits"
      | "weightTasks"
      | "wordsPerPoint"
      | "focusMinutesPerPoint",
    fallback: number,
    min = 0,
    target: HTMLElement = containerEl
  ): void => {
    // 每键击都全量重算历史贡献分太重：300ms 防抖，停手后才落盘重算。
    let debounceTimer: number | null = null;
    new Setting(target)
      .setName(t(name))
      .setDesc(t(desc))
      .addText((text) =>
        text
          .setPlaceholder(String(fallback))
          .setValue(String(settings[key]))
          .onChange((value) => {
            if (debounceTimer !== null) {
              window.clearTimeout(debounceTimer);
              ctx.weightTimers.delete(debounceTimer);
            }
            const id = window.setTimeout(() => {
              ctx.weightTimers.delete(id);
              debounceTimer = null;
              const parsed = Number(value);
              settings[key] = Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
              save();
              recompute();
            }, 300);
            debounceTimer = id;
            ctx.weightTimers.add(id);
          })
      );
  };
  numberSetting("单日贡献分封顶", "防止单日刷分拉爆热力图，0 表示不封顶。默认 120。达到封顶后，当天后续努力在热力图与地层中不再体现，请按需调高或关闭。", "contributionDailyCap", 120);
  numberSetting("单次写入词数上限", "一次保存/粘贴最多计入的词数，0 表示不封顶。默认 4000。", "wordsPerWriteCap", 4000);
  const weights = containerEl.createEl("details", { cls: "sd-settings-weights" });
  weights.createEl("summary", { text: t("高级权重（默认值已调好，一般无需修改）") });
  numberSetting("权重：新建笔记（每篇）", "默认 2 分。", "weightNotesCreated", 2, 0, weights);
  numberSetting("权重：编辑会话（每次）", "默认 1 分。", "weightEdits", 1, 0, weights);
  numberSetting("权重：完成任务（每条）", "默认 1 分。", "weightTasks", 1, 0, weights);
  numberSetting("权重：每多少新增词得 1 分", "默认 100 词。", "wordsPerPoint", 100, 1, weights);
  numberSetting("权重：每多少专注分钟得 1 分", "默认 25 分钟。", "focusMinutesPerPoint", 25, 1, weights);
  containerEl.createDiv({
    cls: "sd-setup-hint",
    text: t("修改权重或封顶后会立即全量重算历史贡献分。Agent 写入只计「AI 新增词」，不重复计入人类写作统计。"),
  });
}
