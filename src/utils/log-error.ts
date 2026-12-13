import type { DiagnosticRecord } from "../types";

/** 诊断接收器：Store 满足该接口；启动早期或测试可传 null，仅打印控制台。 */
export interface DiagnosticSink {
  logDiagnostic(
    category: DiagnosticRecord["category"],
    message: string,
    detail?: string,
    schedule?: boolean
  ): void;
}

/**
 * 最小错误日志封装：console.error + 追加诊断列表（复用 Store 的带上限通道，
 * 当前上限 300 条）。不触发额外保存（schedule=false），避免持续失败时保存风暴。
 */
export function logError(
  sink: DiagnosticSink | null | undefined,
  scope: string,
  error: unknown,
  category: DiagnosticRecord["category"] = "storage"
): void {
  console.error(`Sediment: ${scope}`, error);
  const detail = error instanceof Error ? error.message : String(error);
  try {
    sink?.logDiagnostic(category, scope, detail, false);
  } catch (sinkError) {
    // 诊断通道自身失败不得冒泡，否则会覆盖调用方原本要处理的错误。
    console.error("Sediment: 诊断日志写入失败", sinkError);
  }
}

/** 警告级日志：console.warn + 诊断列表，不触发保存。用于「已跳过的正常分支」等提示。 */
export function logWarning(
  sink: DiagnosticSink | null | undefined,
  scope: string,
  message: string,
  category: DiagnosticRecord["category"] = "storage"
): void {
  console.warn(`Sediment: ${scope}`, message);
  try {
    sink?.logDiagnostic(category, scope, message, false);
  } catch {
    // 诊断通道自身失败不得冒泡。
  }
}
