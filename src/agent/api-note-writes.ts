/** AgentApi 的笔记写方法（write_note / add_memo）。
 *  混入到 AgentApi 原型，对外 API 不变；confirm 挂起、门禁与快照复用类的公开方法。 */

import { TFile } from "obsidian";
import { needsReview } from "./review-policy";
import { tf } from "../i18n";
import { countWords } from "../tracker";
import { dateKey, dailyNotePath, isValidDateKey, parseKey } from "../utils/dates";
import { ensureFolder, normalizeFolder } from "../utils/vault";
import { safeAgentPath } from "./api";
import { ApiError } from "./errors";
import { stampAgentProvenance } from "./api-helpers";
import type { AgentApi, WithPending, WriteMeta } from "./api";
import type { MemoRecord } from "../types";

export interface NoteWriteMethods {
  writeNote(
    path: string,
    content: string,
    mode?: "create" | "overwrite" | "append",
    bypassConfirm?: boolean,
    meta?: WriteMeta
  ): Promise<{ path: string; pending?: true; pendingId?: string; message?: string }>;
  addMemo(
    text: string,
    tags?: string[],
    sourcePath?: string,
    sourceLine?: number,
    bypassConfirm?: boolean,
    meta?: WriteMeta
  ): Promise<WithPending<MemoRecord | null>>;
}

export const noteWriteMethods: NoteWriteMethods = {
  async writeNote(this: AgentApi, path, content, mode = "create", bypassConfirm = false, meta?: WriteMeta) {
    const safe = safeAgentPath(path, this.vault.configDir);
    this.assertPathAllowed(safe, mode === "overwrite" ? "overwrite" : mode === "append" ? "patch" : "create");
    const folder = safe.includes("/") ? safe.slice(0, safe.lastIndexOf("/")) : "";
    const existing = this.vault.getAbstractFileByPath(safe);
    if (mode === "create" && existing) throw new ApiError("CONFLICT", `笔记已存在：${safe}`, 409);
    // append/overwrite 落到不存在的路径时实际会新建文件，必须单独要求「允许新建」。
    if (!(existing instanceof TFile) && mode !== "create") this.assertOperation("create");
    let previous = existing instanceof TFile ? await this.vault.read(existing) : "";

    const knowledgeBase = normalizeFolder(this.plugin.store.settings.knowledgeFolder);
    const finalContent =
      !meta?.replay && mode === "create" && knowledgeBase.length > 0 && safe.startsWith(`${knowledgeBase}/`)
        ? stampAgentProvenance(content, meta?.agent || "agent", dateKey(new Date()))
        : content;

    if (!bypassConfirm && needsReview(this.plugin.store.settings, safe, meta, mode)) {
      const after = mode === "append" && existing instanceof TFile
        ? `${previous.trimEnd()}\n\n${finalContent}`
        : finalContent;
      return {
        ...this.holdForConfirm(
          "write_note", safe, "write_note", { path: safe, content: finalContent, mode },
          previous, after, { ...meta, expectAbsent: !(existing instanceof TFile) }
        ),
        path: safe,
      };
    }

    await ensureFolder(this.vault, folder);
    this.plugin.tracker.markAgentWrite(safe);
    let written = finalContent;
    if (existing instanceof TFile) {
      await this.vault.process(existing, (current) => {
        previous = current;
        written = mode === "append" && !meta?.frozenAppend ? `${current.trimEnd()}\n\n${finalContent}` : finalContent;
        meta?.checkBase?.(current, written);
        this.backupNote(safe, current, meta);
        return written;
      });
    } else {
      meta?.checkBase?.(null, finalContent);
      await this.vault.create(safe, finalContent);
    }
    // 只记真实新增：覆盖时减去原文词数，追加时只算追加段。
    const added = mode === "append"
      ? countWords(finalContent)
      : Math.max(0, countWords(written) - countWords(previous));
    this.plugin.store.updateDay(this.plugin.store.todayKey(), (day) => {
      day.aiWordsAdded += added;
    });
    return { path: safe };
  },

  async addMemo(this: AgentApi, text, tags = [], sourcePath?, sourceLine?, bypassConfirm = false, meta?: WriteMeta) {
    // 重放用挂起时固化的日期与路径：跨零点采纳不能写进第二天的日记。
    const today = meta?.date && isValidDateKey(meta.date) ? meta.date : dateKey(new Date());
    const daily = meta?.path ?? dailyNotePath(this.plugin.store.settings, parseKey(today));
    const abstract = this.vault.getAbstractFileByPath(daily);
    const dailyExists = abstract instanceof TFile;
    this.assertPathAllowed(daily, dailyExists ? "patch" : "create");
    if (!bypassConfirm && needsReview(this.plugin.store.settings, daily, meta)) {
      const before = dailyExists ? await this.vault.read(abstract) : "";
      const tagStr = tags.length ? `\n标签：${tags.map((tag) => `#${String(tag).replace(/^#/, "")}`).join(" ")}` : "";
      return this.holdForConfirm(
        "add_memo", daily, "memo", { text, tags, sourcePath, sourceLine, path: daily, date: today }, before,
        tf("记一条速记到 {path}", { path: daily }) + `\n${String(text ?? "").trim()}${tagStr}`, meta
      );
    }
    // 条目式写入同样要可回退：落盘前给已存在的日记建快照。

    return this.plugin.memos.add(
      text, tags, sourcePath ? { path: sourcePath, line: sourceLine ?? 1 } : undefined, {
        date: today, path: daily,
        beforeWrite: (current, next) => {
          meta?.checkBase?.(current, next);
          if (current !== null) this.backupNote(daily, current, meta);
        },
      }
    );
  },
};
