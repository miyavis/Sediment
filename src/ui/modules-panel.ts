import { confirmAction } from "./confirm-modal";
import { Setting, setIcon } from "obsidian";
import { enabled, features, FEATURES, MODULES, toggleFeature, type Feature } from "../modules";
import { t, tf } from "../i18n";
import type { SedimentPlugin } from "../main";

export function renderModules(root: HTMLElement, plugin: SedimentPlugin, redraw?: () => void): void {
  const s = plugin.store.settings;
  const save = () => {
    plugin.applyModules();
    void plugin.store.save();
    plugin.refreshViews();
    redraw?.();
  };
  const modes = root.createDiv({ cls: "sd-modes" });
  for (const [value, name, icon, desc] of [
    ["simple", t("精简模式"), "shield-check", t("仅审计与接入")],
    ["enhanced", t("增强模式"), "layers", t("增加日常记录与分析")],
    ["custom", t("自定义模式"), "sliders-horizontal", t("自由组合扩展")],
  ] as const) {
    const active = features({ ...s, profile: value });
    const count = 11 + Number(active.includes("memo")) + Number(active.includes("logs")) +
      Number(active.includes("tasks")) + Number(["memo","logs","stats","agentTasks"].every(key => active.some(k => k === key)));
    const card = modes.createEl("button", { attr: { "aria-pressed": String(s.profile === value) } });
    setIcon(card.createSpan(), icon);
    card.createEl("strong", { text: name });
    card.createSpan({ text: desc });
    card.createEl("small", { text: active.length + " " + t("扩展模块") + " · " + count + " MCP" });
    card.onclick = () => { s.profile = value; save(); };
  }
  root.createEl("p", { cls: "sd-card-sub", text: tf("已启用 {n} 个扩展。关闭扩展保留历史数据。切换后请刷新 MCP 工具列表。", { n: features(s).length }) });
  root.createEl("p", { cls: "sd-card-sub", text: t("Agent 任务依赖速记和待办，年度画像依赖知识地层和写作统计。关联开关自动同步。") });
  const labels: Partial<Record<Feature, string>> = { memo: t("内容管理"), stats: t("数据与洞察"), focus: t("效率与外观") };
  for (const key of [...FEATURES.filter(k => k !== "focus" && k !== "decor"), "focus", "decor"] as const) {
    if (key in labels) root.createEl("h4", { text: labels[key] });
    new Setting(root).setName(t(MODULES[key])).addToggle(field =>
      field.setValue(enabled(s, key)).onChange(async value => {
        const next = { ...s };
        toggleFeature(next, key, value);
        const linked = FEATURES.filter(k => k !== key && enabled(next, k) !== enabled(s, k));
        if (linked.length && !await confirmAction(plugin.app, t("同步调整关联模块") + " · " + linked.map(k => t(MODULES[k])).join("、"))) {
          field.setValue(!value);
          return;
        }
        toggleFeature(s, key, value);
        save();
      }));
  }
}
