/** AgentApi 的局部修改方法（patch_note / update_frontmatter）。
 *  混入到 AgentApi 原型，对外 API 不变；乐观锁、快照、confirm 挂起复用类的公开方法。 */

import { TFile } from "obsidian";
import { needsReview } from "./review-policy";
import { countWords } from "../tracker";
import { safeAgentPath } from "./api";
import { ApiError } from "./errors";
import { applyFrontmatterUpdate, findSection, lineChanges, simpleDiff, versionOf } from "./api-helpers";
import type { AgentApi, WriteMeta } from "./api";

export interface PatchInput {
  path: string;
  heading?: string;
  find?: string;
  content: string;
  mode?: "replace" | "append" | "prepend";
  operation?: "append_under_heading" | "prepend_under_heading" | "replace_block" | "update_frontmatter";
  index?: number;
  ifMatch?: string;
  expectedMtime?: number;
  dryRun?: boolean;
}

/** 把一次 patch 作用到给定文本上，返回新文本。纯函数、不触盘、不改参数。
 *  patchNote 落盘与同源待审项的 after 重算共用同一套定位逻辑，避免两处漂移。
 *  锚点丢失/歧义时返回失败原因，由调用方决定抛错还是保留旧预览。 */
export type PatchPreview =
  | { ok: true; result: string; createdHeading: boolean }
  | { ok: false; code: "AMBIGUOUS_MATCH" | "NOT_FOUND" | "MISSING_ANCHOR"; count?: number };

export function applyPatchToText(before: string, input: PatchInput): PatchPreview {
  const content = String(input.content ?? "");
  const mode = input.operation === "append_under_heading" ? "append"
    : input.operation === "prepend_under_heading" ? "prepend"
    : input.mode ?? "replace";

  if (input.find) {
    const positions: number[] = [];
    let from = 0;
    for (;;) {
      const at = before.indexOf(input.find, from);
      if (at < 0) break;
      positions.push(at);
      from = at + input.find.length;
    }
    if (positions.length > 1 && input.index === undefined) {
      return { ok: false, code: "AMBIGUOUS_MATCH", count: positions.length };
    }
    const position = positions[input.index ?? 0];
    if (position === undefined) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, result: before.slice(0, position) + content + before.slice(position + input.find.length), createdHeading: false };
  }

  if (input.heading) {
    const section = findSection(before, input.heading, input.index ?? 0);
    if (!section) {
      return { ok: true, result: `${before.trimEnd()}\n\n${input.heading}\n${content}\n`, createdHeading: true };
    }
    const body = section.lines.slice(section.start, section.end);
    const incoming = content.split("\n");
    const nextBody = mode === "replace" ? incoming : mode === "append" ? [...body, "", ...incoming] : [...incoming, "", ...body];
    return {
      ok: true,
      result: [...section.lines.slice(0, section.start), ...nextBody, ...section.lines.slice(section.end)].join("\n"),
      createdHeading: false,
    };
  }

  return { ok: false, code: "MISSING_ANCHOR" };
}

/** 把定位失败统一转成同形的 ApiError（code 与中文文案保持不变），供落盘回调与预览分支共用。 */
function patchError(preview: Extract<PatchPreview, { ok: false }>, input: PatchInput): ApiError {
  if (preview.code === "AMBIGUOUS_MATCH") {
    return new ApiError("AMBIGUOUS_MATCH", `文本片段在文中出现 ${preview.count} 次，请提供更多上下文或指定 index`);
  }
  if (preview.code === "NOT_FOUND") return new ApiError("NOT_FOUND", `未找到文本片段：${input.find}`, 404);
  return new ApiError("MISSING_ANCHOR", "patch_note 需要 heading 或 find 参数");
}

interface PatchResult {
  path: string;
  version: string;
  mtime: number;
  snapshotId?: string;
  diffSummary: { addedLines: number; removedLines: number };
  previewDiff?: string;
  createdHeading?: boolean;
  pending?: true;
  pendingId?: string;
  message?: string;
}

export interface PatchMethods {
  patchNote(input: PatchInput, bypassConfirm?: boolean, meta?: WriteMeta): Promise<PatchResult>;
  updateFrontmatter(
    path: string,
    updates: Record<string, unknown>,
    ifMatch?: string,
    bypassConfirm?: boolean,
    meta?: WriteMeta
  ): Promise<{ path: string; version: string; pending?: true; pendingId?: string; message?: string }>;
}

export const patchMethods: PatchMethods = {
  async patchNote(this: AgentApi, input, bypassConfirm = false, meta?: WriteMeta) {
    const safe = safeAgentPath(input.path, this.vault.configDir);
    this.assertPathAllowed(safe, "patch");
    const file = this.vault.getAbstractFileByPath(safe);
    if (!(file instanceof TFile)) throw new ApiError("NOT_FOUND", `笔记不存在：${safe}`, 404);
    const before = await this.vault.read(file);

    if (typeof input.expectedMtime === "number" && input.expectedMtime !== file.stat.mtime) {
      throw new ApiError("VERSION_CONFLICT", `文件已被修改：${safe}，请重新读取后再写入`, 409);
    }
    if (input.ifMatch && versionOf(before) !== input.ifMatch) {
      throw new ApiError("VERSION_CONFLICT", `版本冲突：${safe} 已被修改，请重新读取后再写入`, 409);
    }

    if (input.operation === "update_frontmatter") {
      let updates: Record<string, unknown>;
      try {
        updates = JSON.parse(String(input.content ?? "{}")) as Record<string, unknown>;
      } catch {
        throw new ApiError("INVALID_JSON", "update_frontmatter 的 content 必须是 JSON 对象字符串");
      }
      const result = await this.updateFrontmatter(safe, updates, input.ifMatch, bypassConfirm, meta);
      return { ...result, mtime: file.stat.mtime, diffSummary: { addedLines: 0, removedLines: 0 } };
    }

    // 预览与挂起审批只需要「先前读到的 before」算出的结果；真正落盘时必须以 process 回调的当前内容为基线重算，
    // 否则并发编辑会被覆盖成旧副本，快照也会存下过期内容。
    if (input.dryRun || (!bypassConfirm && needsReview(this.plugin.store.settings, safe, meta))) {
      const applied = applyPatchToText(before, input);
      if (!applied.ok) throw patchError(applied, input);
      const { result, createdHeading } = applied;
      const previewSummary = lineChanges(before, result);
      if (input.dryRun) {
        return { path: safe, version: versionOf(result), mtime: file.stat.mtime, diffSummary: previewSummary, previewDiff: simpleDiff(before, result), createdHeading };
      }
      return {
        ...this.holdForConfirm("patch_note", safe, "patch_note", { input }, before, result, meta),
        path: safe, version: versionOf(result), mtime: file.stat.mtime, diffSummary: previewSummary, createdHeading,
      };
    }

    let snapshotId = "";
    let landed = "";
    let createdHeading = false;
    let base = "";
    this.plugin.tracker.markAgentWrite(safe);
    await this.vault.process(file, (current) => {
      base = current;
      if (input.ifMatch && versionOf(current) !== input.ifMatch || typeof input.expectedMtime === "number" && input.expectedMtime !== file.stat.mtime) {
        throw new ApiError("VERSION_CONFLICT", "Note changed before patch commit", 409);
      }
      const next = applyPatchToText(current, input);
      if (!next.ok) throw patchError(next, input);
      meta?.checkBase?.(current, next.result);
      snapshotId = this.backupNote(safe, current, meta);
      landed = next.result;
      createdHeading = next.createdHeading;
      return next.result;
    });
    const diffSummary = lineChanges(base, landed);
    this.plugin.store.updateDay(this.plugin.store.todayKey(), (day) => {
      day.aiWordsAdded += Math.max(0, countWords(landed) - countWords(base));
    });
    return { path: safe, version: versionOf(landed), mtime: file.stat.mtime, snapshotId: snapshotId || undefined, diffSummary, createdHeading };
  },

  async updateFrontmatter(this: AgentApi, path, updates, ifMatch?, bypassConfirm = false, meta?: WriteMeta) {
    const safe = safeAgentPath(path, this.vault.configDir);
    this.assertPathAllowed(safe, "patch");
    const file = this.vault.getAbstractFileByPath(safe);
    if (!(file instanceof TFile)) throw new ApiError("NOT_FOUND", `笔记不存在：${safe}`, 404);
    const before = await this.vault.read(file);
    if (ifMatch && versionOf(before) !== ifMatch) {
      throw new ApiError("VERSION_CONFLICT", `版本冲突：${safe} 已被修改，请重新读取后再写入`, 409);
    }
    const result = applyFrontmatterUpdate(before, updates);
    if (!bypassConfirm && needsReview(this.plugin.store.settings, safe, meta)) {
      return {
        ...this.holdForConfirm("frontmatter", safe, "frontmatter", { path: safe, updates, ifMatch }, before, result, meta),
        path: safe, version: versionOf(result),
      };
    }
    this.plugin.tracker.markAgentWrite(safe);
    let landed = "";
    await this.vault.process(file, (current) => {
      if (ifMatch && versionOf(current) !== ifMatch) {
        throw new ApiError("VERSION_CONFLICT", "Note changed before frontmatter commit", 409);
      }
      landed = applyFrontmatterUpdate(current, updates);
      meta?.checkBase?.(current, landed);
      this.backupNote(safe, current, meta);
      return landed;
    });
    return { path: safe, version: versionOf(landed) };
  },
};
