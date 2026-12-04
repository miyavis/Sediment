/**
 * 轻量 i18n：中文为源语言，英文通过 zh→en 词典映射。
 * locale 由设置 language（auto/zh/en）决定，auto 时跟随 Obsidian 的 moment.locale()。
 * 静态 UI 文案用 t("中文")；带变量的句子用 tf("中文 {n}", { n })。
 */

import { EN } from "./i18n/dict-en";

export type Locale = "zh" | "en";
export type LanguageSetting = "auto" | "zh" | "en";

let locale: Locale = "zh";

export function setLocale(next: Locale): void {
  locale = next;
}

export function getLocale(): Locale {
  return locale;
}

/** 跟随 Obsidian 界面语言：moment.locale() 以 zh 开头视为中文，否则英文。 */
export function detectLocale(): Locale {
  try {
    const moment = (window as unknown as { moment?: { locale?: () => string } }).moment;
    const lang = typeof moment?.locale === "function" ? String(moment.locale()) : "";
    return lang.toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch {
    return "zh";
  }
}

export function resolveLocale(setting: LanguageSetting): Locale {
  return setting === "auto" ? detectLocale() : setting;
}

/**
 * 从持久化数据（loadData 原始结果）预读语言设置，供 store.load() 之前设置 locale，
 * 保证启动阶段的迁移警告 Notice 使用用户语言而非默认中文。非法/缺失回退 auto。
 */
export function localeFromPersisted(raw: unknown): Locale {
  const settings =
    typeof raw === "object" && raw !== null ? (raw as { settings?: unknown }).settings : undefined;
  const language =
    typeof settings === "object" && settings !== null ? (settings as { language?: unknown }).language : undefined;
  const setting: LanguageSetting =
    language === "zh" || language === "en" || language === "auto" ? language : "auto";
  return resolveLocale(setting);
}


/** 取当前语言的文案；英文未收录时回退中文源串。 */
export function t(zh: string): string {
  return locale === "en" ? EN[zh] ?? zh : zh;
}

/** 带变量的文案：源串用 {name} 占位，如 tf("已记录 {n} 条", { n: 3 })。 */
export function tf(zh: string, vars: Record<string, string | number>): string {
  return t(zh).replace(/\{(\w+)\}/g, (_match, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`
  );
}
