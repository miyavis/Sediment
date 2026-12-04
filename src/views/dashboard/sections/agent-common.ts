/** 智能体工坊各模块共享的纯函数与轻量卡片。 */
import { t, tf } from "../../../i18n";
import { applyPatchToText, type PatchInput } from "../../../agent/api-patch";
import type { PendingWriteRecord } from "../../../types";

/** 空队列也保留卡片骨架，避免「没数据就什么都不显示」的突兀感；用紧凑样式少占空间。 */
export function auditEmptyCard(root: HTMLElement, title: string, message: string): void {
  const card = root.createDiv({ cls: "sd-card sd-card-empty" });
  card.createDiv({ cls: "sd-card-title", text: title });
  card.createDiv({ cls: "sd-card-sub", text: message });
}

/**
 * 计算同源组按顺序全部采纳后的最终文本（纯计算，不落盘）。
 * 与 approvePendingBatch 的 replay 顺序一致：ids 已按时间升序（最旧在前）。
 * - patch_note：在当前文本上重放补丁；
 * - write_note(create/overwrite)：整篇替换，after 已是含来源属性的最终内容。
 * append/prepend 与其它种类无法可靠叠加，返回 null，UI 不展示批量入口。
 */
export function combinedWriteResult(pending: PendingWriteRecord[], ids: string[]): string | null {
  const items = ids.map((id) => pending.find((p) => p.id === id)).filter((p): p is PendingWriteRecord => !!p);
  if (items.length === 0 || items.some((item) => item.expectAbsent)) return null;
  let text = items[0].before;
  for (const item of items) {
    if (item.request.kind === "patch_note") {
      const input = item.request.args.input;
      if (!input || typeof input !== "object" || Array.isArray(input)) return null;
      const preview = applyPatchToText(text, input as PatchInput);
      if (!preview.ok) return null;
      text = preview.result;
      continue;
    }
    if (item.request.kind === "write_note") {
      const rawMode = item.request.args.mode;
      const mode = typeof rawMode === "string" ? rawMode : "create";
      if (mode !== "create" && mode !== "overwrite") return null;
      text = item.after;
      continue;
    }
    return null;
  }
  return text;
}

/** 驳回确认文案：单条带路径，同源批量带条数；两处 UI 共用，避免文案漂移。 */
export function rejectConfirmMessage(count: number, path = ""): string {
  return count > 1
    ? tf("驳回这 {n} 条同源待审写入？目标文件不会被修改，Agent 可重新发起。", { n: count })
    : tf("驳回「{path}」的待审写入？目标文件不会被修改，Agent 可重新发起。", { path });
}

/** 客户端 id → 展示名；未知 id 原样显示，空 id 归为「未署名客户端」。 */
const AGENT_LABELS: Record<string, string> = {
  opencode: "OpenCode",
  qoder: "Qoder",
  "qoder-cn": "Qoder CN",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
  cline: "Cline CLI",
  "cline-ide": "Cline (VS Code)",
  gemini: "Gemini CLI",
  windsurf: "Windsurf",
  "windsurf-next": "Windsurf Next",
};

export function agentLabel(agent: string): string {
  if (!agent || agent === "unknown") return t("未署名客户端");
  return AGENT_LABELS[agent] ?? agent;
}
