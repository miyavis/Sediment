import { TFile } from "obsidian";
import type { SedimentPlugin } from "../main";
import type { WriteDecisionRecord } from "../types";
import { contentHash } from "../utils/hash";
import { t } from "../i18n";
import { restoreBackup } from "./audit";

export function groupByKey<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id) ?? [];
    group.push(item);
    groups.set(id, group);
  }
  return [...groups.values()];
}

// Newest first. Never cross an intervening edit, even within a named set.
export function recoveryTarget(rows: WriteDecisionRecord[]) {
  const latest = rows[0];
  const first = rows[rows.length - 1];
  if (!latest?.afterHash || !first.snapshotId || !first.beforeHash) return null;
  if (rows.some((row, i) => row.decision !== "approved" || row.path !== latest.path ||
    row.agent !== latest.agent || row.changeSetId !== latest.changeSetId ||
    !row.beforeHash || !row.afterHash || (i > 0 && row.afterHash !== rows[i - 1].beforeHash))) return null;
  return { path: first.path, id: first.snapshotId, expectedHash: latest.afterHash, snapshotHash: first.beforeHash };
}

export async function restoreSet(plugin: SedimentPlugin, rows: WriteDecisionRecord[]) {
  const results: string[] = [];
  for (const history of groupByKey(rows, row => row.path)) {
    const target = recoveryTarget(history);
    const path = history[0].path;
    try {
      if (!target) throw new Error(t("无可用快照或版本不连续"));
      const file = plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error(t("文件不存在"));
      if (!plugin.store.data.snapshots.some(s => s.id === target.id && s.path === path)) {
        throw new Error(t("无可用快照或版本不连续"));
      }
      await restoreBackup(plugin, file, target.id, target);
      results.push(path + " · " + t("已恢复"));
    } catch (error) {
      results.push(path + " · " + String(error));
    }
  }
  return results;
}

export async function scanChanges(plugin: SedimentPlugin) {
  const rows = plugin.store.data.writeDecisions.filter(row => row.decision === "approved");
  const results: string[] = [];
  for (const [latest] of groupByKey(rows, row => row.path)) {
    if (!latest.afterHash) continue;
    const file = plugin.app.vault.getAbstractFileByPath(latest.path);
    try {
      if (!(file instanceof TFile)) results.push(latest.path + " · " + t("文件不存在"));
      else if (contentHash(await plugin.app.vault.read(file)) !== latest.afterHash) {
        results.push(latest.path + " · " + t("文件已有后续修改"));
      }
    } catch (error) {
      results.push(latest.path + " · " + String(error));
    }
  }
  return results;
}
