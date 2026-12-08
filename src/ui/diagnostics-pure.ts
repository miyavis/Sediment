import type { DiagnosticRecord } from "../types";

/** 诊断弹窗展示与「复制日志」共用的上限：导出什么由界面上看得到的内容决定。 */
export const DIAGNOSTIC_EXPORT_LIMIT = 100;

/** 生成「复制日志」的文本：只导出当前展示的条目，超出部分以 total 标注，避免静默带走未展示记录。 */
export function diagnosticExport(
  records: readonly DiagnosticRecord[],
  limit = DIAGNOSTIC_EXPORT_LIMIT
): { text: string; exported: number; total: number } {
  const shown = records.slice(0, Math.max(0, limit));
  return { text: JSON.stringify(shown, null, 2), exported: shown.length, total: records.length };
}
