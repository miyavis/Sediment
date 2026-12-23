import { TFile, type Vault } from "obsidian";
import { t } from "../i18n";
import { contentHash } from "../utils/hash";
import { fileExists, fileMtimeMs, readTextFile } from "../utils/node";
import { vaultGetFullPath } from "../utils/vault";
import type { SedimentPlugin } from "../main";

function backupDirectory(vault: Vault): string | null {
  return vaultGetFullPath(vault, `${vault.configDir}/plugins/sediment/backups`);
}

export interface BackupInfo {
  name: string;
  mtimeMs: number;
}

/** 一次目录列举拿到多个笔记的快照，供审核列表批量使用（避免逐行同步 IO）。
 *  关联口径以 store.data.snapshots 的精确 path 为准，不再从文件名反推路径：
 *  `a/b.md` 与 `a_b.md` 的扁平化后缀完全相同，后缀匹配会把快照串到别的笔记。 */
export function listBackupsMap(plugin: SedimentPlugin, paths: string[]): Map<string, BackupInfo[]> {
  const map = new Map<string, BackupInfo[]>(paths.map((path) => [path, []]));
  const directory = backupDirectory(plugin.app.vault);
  if (!directory || !fileExists(directory)) return map;
  const wanted = new Set(paths);
  for (const snapshot of plugin.store.data.snapshots ?? []) {
    if (!wanted.has(snapshot.path)) continue;
    if (!isValidBackupName(snapshot.id)) continue;
    const file = `${directory}/${snapshot.id}`;
    if (!fileExists(file)) continue;
    map.get(snapshot.path)?.push({ name: snapshot.id, mtimeMs: fileMtimeMs(file).mtimeMs });
  }
  for (const backups of map.values()) backups.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return map;
}

/** 列出某个笔记在插件 backups 目录里的历史快照。 */
export function listBackups(plugin: SedimentPlugin, path: string): BackupInfo[] {
  return listBackupsMap(plugin, [path]).get(path) ?? [];
}

/** 快照名校验：快照 id 形如 `<时间戳>-<笔记路径>`，路径可含中文、空格与常见标点。
 *  只拒绝会逃逸 backups 目录的字符（路径分隔符、`..`、NUL/控制字符），不限制为 ASCII。
 *  旧版 `/^[A-Za-z0-9._-]+$/` 会把中文笔记的快照误判为非法，导致差异对比读到空串
 *  （左栏空白、全部算新增行），且恢复时抛「非法快照文件名」。 */
function isValidBackupName(name: string): boolean {
  if (!name || name === "." || name.includes("..")) return false;
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    // 47='/' 92='\' 为路径分隔符；<32 与 127 为控制字符/NUL。
    if (code === 47 || code === 92 || code < 32 || code === 127) return false;
  }
  return true;
}

export type BackupRead =
  | { ok: true; content: string }
  | { ok: false; reason: "invalid-name" | "missing" | "read-failed" | "corrupt" };

/** 类型化读取：调用方可以区分「名字非法/文件被清理/读失败」，不再把空串当成空笔记。 */
export function readBackupResult(plugin: SedimentPlugin, name: string): BackupRead {
  if (!isValidBackupName(name)) return { ok: false, reason: "invalid-name" };
  const directory = backupDirectory(plugin.app.vault);
  if (!directory) return { ok: false, reason: "missing" };
  const file = `${directory}/${name}`;
  if (!fileExists(file)) return { ok: false, reason: "missing" };
  try {
    const content = readTextFile(file, "utf8");
    // 空文件默认是被截断/写坏的快照；只有创建时就登记为空的快照才允许按空笔记恢复。
    // 这样「恢复前内容本来为空」的回退副本可用，又不把截断文件当成空笔记清空正文。
    if (content === "") {
      const knownEmpty =
        plugin.store?.data?.snapshots?.some((snapshot) => snapshot.id === name && snapshot.empty === true) ?? false;
      if (!knownEmpty) return { ok: false, reason: "corrupt" };
    }
    return { ok: true, content };
  } catch {
    return { ok: false, reason: "read-failed" };
  }
}

export function readBackup(plugin: SedimentPlugin, name: string): string {
  const result = readBackupResult(plugin, name);
  return result.ok ? result.content : "";
}

export interface RestoreBackupMeta {
  pendingId?: string;
  expectedHash?: string;
  snapshotHash?: string;
  checkBase?: (current: string | null) => void;
  tool?: string;
  agent?: string;
}

/**
 * 恢复快照：先给当前内容做一份可回滚快照，再覆盖，并写一条审批决定。
 * 恢复来源快照 id 会保留在决策里，时间线可以回答「谁在何时恢复了哪一份」。
 */
export async function restoreBackup(
  plugin: SedimentPlugin,
  file: TFile,
  name: string,
  meta: RestoreBackupMeta = {}
): Promise<void> {
  if (!isValidBackupName(name)) {
    throw new Error(`非法快照文件名：${name}`);
  }
  // 快照文件可能已被保留策略清理，或列举后到读取之间被删除；
  // 此时绝不能把笔记覆盖成空内容，必须按读取结果失败中止。
  const snapshot = readBackupResult(plugin, name);
  if (!snapshot.ok) {
    const reason =
      snapshot.reason === "read-failed"
        ? `快照文件读取失败，已中止恢复：${name}`
        : snapshot.reason === "corrupt"
          ? `快照文件内容为空或已损坏，已中止恢复：${name}`
          : `快照文件不存在或已被清理：${name}`;
    throw new Error(reason);
  }
  const content = snapshot.content;
  if (meta.snapshotHash && contentHash(content) !== meta.snapshotHash) throw new Error(t("快照内容不匹配"));
  // 恢复本身也必须可再撤销：先保存当前内容，且清理时不得删掉正在恢复的源快照。
  const api = (plugin as SedimentPlugin & {
    agentApi?: { backupNote?: (path: string, content: string, meta?: RestoreBackupMeta, preserveId?: string) => string };
  }).agentApi;
  // 「回退前快照」必须取 process 回调给出的当前内容：并发编辑发生在读取之后，
  // 用先前读到的副本建快照会让这次回退本身不可撤销。
  let beforeHash = "";
  await plugin.app.vault.process(file, (current) => {
    meta.checkBase?.(current);
    if (meta.expectedHash && contentHash(current) !== meta.expectedHash) throw new Error(t("文件已有后续修改"));
    const rollbackId = api?.backupNote?.(file.path, current, {
      tool: meta.tool ?? "restore_snapshot",
      agent: meta.agent ?? "user",
    }, name);
    // 没有回退保险就不覆盖：审计快照关闭或备份写入失败时 backupNote 返回空串。
    if (!rollbackId) {
      throw new Error(`${t("回退前快照创建失败")}，已中止恢复以保护当前笔记`);
    }
    beforeHash = contentHash(current);
    return content;
  });
  // 不可逆恢复必须留下审批决定：审计记录不可静默缺失。
  plugin.store.recordWriteDecision(
    {
      id: meta.pendingId ?? `restore:${name}:${Date.now()}`,
      tool: meta.tool ?? "restore_snapshot",
      agent: meta.agent ?? "user",
      path: file.path,
      beforeHash,
      afterHash: contentHash(content),
      snapshotId: name,
    },
    "approved",
    "restore_snapshot"
  );
}
