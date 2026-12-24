/** Agent 写入安全辅助：幂等键与审计脱敏。 */

import { contentHash } from "../utils/hash";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(",")}}`;
}

/** 相同工具、相同调用者、相同参数得到同一个键，便于去重与幂等重试。 */
export function idempotencyKey(tool: string, actor: string, payload: unknown): string {
  return contentHash(`${tool}\u0000${actor}\u0000${stableStringify(payload)}`);
}

/** 审计记录只保存路径，去掉查询串中的 token 等敏感参数。 */
export function redactAuditPath(path: string): string {
  return String(path ?? "").split("?")[0].split("#")[0];
}

export interface IdempotencyRecord {
  status: number;
  body: string;
}

export interface IdempotencyStoreOptions {
  /** 结果复用窗口；默认 5 分钟。 */
  ttlMs?: number;
  /** 条目上限；超出时淘汰最早登记的条目。 */
  maxEntries?: number;
  now?: () => number;
}

export const IDEMPOTENCY_TTL_MS = 5 * 60_000;
export const IDEMPOTENCY_MAX_ENTRIES = 200;

interface IdempotencyEntry {
  expiresAt: number;
  settled: boolean;
  promise: Promise<IdempotencyRecord | null>;
  resolve: (record: IdempotencyRecord | null) => void;
}

/**
 * 最小可用的写入幂等存储（内存）：同 scope（幂等键 + 方法 + 路径 + actor）在窗口内复用首次结果。
 *  - 并发重放共享同一个 Promise，避免重复落盘 / 重复挂起（pendingId 也随之复用）；
 *  - 失败结果（null）不缓存，允许同 key 重试；
 *  - 条目有上限与过期清理，不会无界增长。
 */
export class IdempotencyStore {
  private readonly entries = new Map<string, IdempotencyEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: IdempotencyStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? IDEMPOTENCY_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? IDEMPOTENCY_MAX_ENTRIES);
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * 登记一次请求占位：已存在同 scope 的条目（仍在执行或已完成）时返回其结果 Promise，
   * 否则登记占位并返回 null，由调用方执行后用 settle 落定。
   */
  get nowMs(): number { return this.now(); }
  get retentionMs(): number { return this.ttlMs; }

  claim(scope: string): Promise<IdempotencyRecord | null> | null {
    this.purge();
    const existing = this.entries.get(scope);
    if (existing) {
      // 命中即续期：长重试链不会在窗口中途失效。
      existing.expiresAt = this.now() + this.ttlMs;
      return existing.promise;
    }
    let resolve!: (record: IdempotencyRecord | null) => void;
    const promise = new Promise<IdempotencyRecord | null>((done) => {
      resolve = done;
    });
    this.entries.set(scope, { expiresAt: this.now() + this.ttlMs, settled: false, promise, resolve });
    this.trim();
    return null;
  }

  /** 落定占位：record 为 null 表示本次请求失败，不缓存（同 key 可重试）。 */
  settle(scope: string, record: IdempotencyRecord | null): void {
    const entry = this.entries.get(scope);
    if (!entry) return;
    if (entry.settled) return;
    entry.settled = true;
    entry.expiresAt = this.now() + this.ttlMs;
    if (record === null) this.entries.delete(scope);
    entry.resolve(record);
    this.trim();
  }

  private purge(): void {
    const now = this.now();
    for (const [scope, entry] of this.entries) {
      if (entry.settled && entry.expiresAt <= now) this.entries.delete(scope);
    }
  }

  private trim(): void {
    while (this.entries.size > this.maxEntries) {
      // Never evict unresolved claims: waiters still need their result.
      const oldest = Array.from(this.entries).find(([, entry]) => entry.settled);
      if (!oldest) break;
      this.entries.delete(oldest[0]);
    }
  }
}

/** 从文本中移除已知敏感串（令牌、密钥）。 */
export function redactSecrets(text: string, secrets: string[]): string {
  let result = String(text ?? "");
  for (const secret of secrets.filter((item) => item && item.length > 0)) {
    result = result.split(secret).join("[REDACTED]");
  }
  return result;
}
