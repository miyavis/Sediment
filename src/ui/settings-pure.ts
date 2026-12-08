import type { WorkMode } from "../agent/work-mode";

export interface WorkModePermissions {
  read: boolean;
  create: boolean;
  patch: boolean;
  overwrite: boolean;
  delete: boolean;
}

/** 切换工作模式时同步重置的 5 个权限开关；删除始终关闭。
 *  未知档位（旧数据或手改配置）按最小权限处理，宁可只读也不越权开放写入。 */
export function permissionsForWorkMode(mode: WorkMode): WorkModePermissions {
  if (mode === "readonly") {
    return { read: true, create: false, patch: false, overwrite: false, delete: false };
  }
  if (mode === "draft") {
    return { read: true, create: true, patch: false, overwrite: false, delete: false };
  }
  if (mode === "confirm" || mode === "auto") {
    return { read: true, create: true, patch: true, overwrite: true, delete: false };
  }
  return { read: true, create: false, patch: false, overwrite: false, delete: false };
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
  // 必须严格是十进制数字串：Number("0x20")=32、Number("1e2")=100 会让输入框与生效端口不一致。
  if (!/^\d+$/.test(value.trim())) return null;
  const port = Number(value.trim());
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

export interface FolderInputResult {
  ok: boolean;
  /** 校验通过后的归一化值（列表按 ", " 连接，去掉空项与结尾斜杠）。 */
  value: string;
  /** 首个不合法片段，供提示使用。 */
  invalid?: string;
}

/** 校验目录输入：拒绝绝对路径、反斜杠、控制字符与 "."/".." 段。
 *  目录会进入路径匹配与建目录逻辑，输入层先挡掉越界写法；列表按逗号拆分。 */
export function validateFolderInput(value: string, list: boolean): FolderInputResult {
  const parts = list ? value.split(/[,，]/) : [value];
  const items: string[] = [];
  for (const part of parts) {
    const item = part.trim().replace(/\/+$/, "");
    if (!item) continue;
    // 控制字符逐码点判断，避免 no-control-regex 规则与晦涩的转义写法。
    const hasControl = [...item].some((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f;
    });
    const invalid =
      hasControl ||
      item.includes("\\") ||
      item.startsWith("/") ||
      /^[A-Za-z]:/.test(item) ||
      // Windows 下尾部点与无后缀名等价，会导致黑白名单匹配漂移。
      item.split("/").some((segment) => segment === "" || segment === "." || segment === ".." || /\.$/.test(segment));
    if (invalid) return { ok: false, value, invalid: item };
    items.push(item);
  }
  return { ok: true, value: list ? items.join(", ") : (items[0] ?? "") };
}
