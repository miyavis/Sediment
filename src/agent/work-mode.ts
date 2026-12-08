/** Agent 工作模式的共享标签（中文源串，渲染处走 t() 翻译）。 */
export const WORK_MODES = ["readonly", "draft", "confirm", "auto"] as const;
export type WorkMode = (typeof WORK_MODES)[number];

export const WORK_MODE_LABELS: Record<WorkMode, string> = {
  readonly: "只读",
  // 旧名「草稿」会让用户以为写入不落盘；该档实际是「可读可新建、不改已有笔记、写入直接落盘」。
  draft: "仅新建",
  confirm: "确认后写入",
  auto: "自动执行",
};

export interface WorkModePermissions {
  read: boolean;
  create: boolean;
  patch: boolean;
  overwrite: boolean;
  delete: boolean;
}

/** 工作模式对应的权限档案；删除始终关闭。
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
