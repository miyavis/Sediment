import type { PendingWriteRecord, SedimentSettings } from "../types";
import type { WriteMeta } from "./api";

function inFolder(path: string, folder: string): boolean {
  const name = folder.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return !!name && !name.split("/").some(part => !part || part === "." || part === "..")
    && path.startsWith(name + "/");
}

export function needsReview(settings: SedimentSettings, path: string, meta?: WriteMeta, operation = "edit"): boolean {
  if (meta?.hold || meta?.changeSetId) return true;
  if (settings.agentReviewFolders?.split(/[,，\n]/).some(folder => inFolder(path.toLowerCase(), folder.toLowerCase()))) return true;
  if (settings.agentReviewOverwrites && operation === "overwrite") return true;
  if (settings.agentWorkMode !== "confirm") return false;
  return operation !== "create" || !inFolder(path, settings.agentAutoCreateFolder ?? "");
}

export function reviewRisk(item: PendingWriteRecord): "low" | "medium" | "high" {
  if (item.stale || item.beforeTruncated || item.afterTruncated || item.request.args.mode === "overwrite"
    || item.request.kind === "revert_agent_change") return "high";
  if (item.expectAbsent) return "low";
  return item.before.length > 100 && item.after.length < item.before.length / 2 ? "high" : "medium";
}

export function setKey(item: { agent: string; changeSetId?: string }): string {
  return JSON.stringify([item.agent, item.changeSetId ?? ""]);
}
