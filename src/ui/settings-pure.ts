import type { WorkMode } from "../agent/work-mode";

export interface WorkModePermissions {
  read: boolean;
  create: boolean;
  patch: boolean;
  overwrite: boolean;
  delete: boolean;
}

/** 切换工作模式时同步重置的 5 个权限开关；删除始终关闭。 */
export function permissionsForWorkMode(mode: WorkMode): WorkModePermissions {
  if (mode === "readonly") {
    return { read: true, create: false, patch: false, overwrite: false, delete: false };
  }
  if (mode === "draft") {
    return { read: true, create: true, patch: false, overwrite: false, delete: false };
  }
  return { read: true, create: true, patch: true, overwrite: true, delete: false };
}

/** 解析日记文件名格式：只接受 YYYY / MM / DD，空值回退默认格式。 */
export function parseDailyNoteFormat(value: string): { format: string; unsupported: string[] } {
  const format = value || "YYYY-MM-DD";
  const unsupported = (format.match(/[A-Za-z_]+/g) ?? []).filter(
    (token) => token !== "YYYY" && token !== "MM" && token !== "DD" && token !== "M" && token !== "D"
  );
  return { format, unsupported };
}

/** 解析备份保留份数：仅正整数有效，否则回退 10。 */
export function parseBackupKeep(value: string): { count: number; valid: boolean } {
  const count = Number(value);
  const valid = Number.isInteger(count) && count > 0;
  return { count: valid ? count : 10, valid };
}

/** 解析本地 API 端口：1–65535 的整数，否则返回 null 表示忽略输入。 */
export function parsePort(value: string): number | null {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}
