import type { SedimentSettings } from "./types";

export const MODULES = {
  memo: "速记", logs: "工作日志", tasks: "待办管理", agentTasks: "Agent 任务管理",
  stats: "写作统计", insights: "知识地层", yearly: "年度画像", focus: "番茄钟",
  semantic: "语义检索增强", decor: "装饰与海报",
} as const;
export type Feature = keyof typeof MODULES;
export type Profile = "simple" | "enhanced" | "custom";
export const FEATURES = Object.keys(MODULES) as Feature[];
const enhanced: Feature[] = ["memo", "logs", "tasks", "agentTasks", "stats", "insights", "semantic"];
const requires: Partial<Record<Feature, Feature[]>> = {
  agentTasks: ["memo", "tasks"], insights: ["stats"], yearly: ["insights"],
};

export function features(s: SedimentSettings): Feature[] {
  if (s.profile === "simple") return [];
  if (s.profile === "enhanced") return [...enhanced];
  const selected = new Set((s.customModules ?? "").split(","));
  return FEATURES.filter(key => selected.has(key) && requires[key]?.every(dep => selected.has(dep)) !== false)
    .filter(key => key !== "yearly" || selected.has("stats"));
}

export function enabled(s: SedimentSettings, key: Feature): boolean {
  return features(s).includes(key);
}

export function toggleFeature(s: SedimentSettings, key: Feature, on: boolean): void {
  const selected = new Set(features(s));
  function change(k: Feature): void {
    if (on) {
      selected.add(k);
      requires[k]?.forEach(change);
    } else {
      selected.delete(k);
      FEATURES.filter(other => requires[other]?.includes(k)).forEach(change);
    }
  }
  change(key);
  s.profile = "custom";
  s.customModules = [...selected].join(",");
}

export const COMMAND_FEATURE: Record<string, Feature> = {
  "open-memos": "memo", "quick-memo": "memo", "weekly-review": "logs",
  "pomodoro-toggle": "focus", "pomodoro-skip": "focus", "snapshot-open-tasks": "tasks",
  "export-today-report": "stats", "rebuild-history": "stats", "note-health": "insights",
  "cycle-art-style": "decor", "copy-embed-code": "stats",
};

const ROUTES: Record<string, Feature> = {
  "/memo": "memo", "/memos": "memo", "/worklog": "logs", "/worklogs": "logs", "/review": "logs",
  "/semantic-search": "semantic", "/tasks": "tasks", "/tasks/complete": "tasks", "/tasks/snapshot": "tasks",
  "/tasks/delegate": "agentTasks", "/agent-task/claim": "agentTasks", "/agent-task/complete": "agentTasks", "/agent-task/status": "agentTasks", "/agent-task/checkpoint": "agentTasks",
  "/stats": "stats", "/today": "stats", "/pomodoro": "focus", "/backlog": "memo",
};

export function routeEnabled(s: SedimentSettings, path: string, scope?: string | null): boolean {
  if (path === "/context") return ["memo","logs","agentTasks","stats"].every(key => enabled(s, key as Feature));
  if (path === "/tasks" && scope === "agent") return enabled(s, "agentTasks");
  return !Object.prototype.hasOwnProperty.call(ROUTES, path) || enabled(s, ROUTES[path]);
}
