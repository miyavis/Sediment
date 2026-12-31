/** AgentApi 的知识沉淀与工作日志方法。
 *  混入到 AgentApi 原型，对外 API 不变；confirm 挂起与门禁复用类的公开委托方法。 */

import { TFile } from "obsidian";
import { contentHash } from "../utils/hash";
import { KnowledgeTemplateError, MAX_TEMPLATE_BYTES, parseKnowledgeTemplateOptions, renderKnowledgeSections, knowledgeProvenance, assertPassiveKnowledge } from "./knowledge-templates";
import { needsReview } from "./review-policy";
import { t, tf } from "../i18n";
import { countWords } from "../tracker";
import { dateKey, hhmm, isValidDateKey } from "../utils/dates";
import { ensureFolder, normalizeFolder } from "../utils/vault";
import { isSafePathSegmentName } from "./access";
import { ApiError, safeAgentPath } from "./api";
import type { AgentApi, KnowledgeInput, WithPending, WorkLogInput, WriteMeta } from "./api";
import type { WorkLogRecord } from "../types";

export interface KnowledgeMethods {
  recordWorkLog(input: WorkLogInput, bypassConfirm?: boolean, meta?: WriteMeta): Promise<WithPending<WorkLogRecord>>;
  addKnowledge(input: KnowledgeInput, bypassConfirm?: boolean, meta?: WriteMeta): Promise<{
    path: string;
    note?: string;
    pending?: true;
    pendingId?: string;
    message?: string;
  }>;
}

/** frontmatter 标量去换行，防止注入额外 YAML 行（3.3）。 */
function fmScalar(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export const knowledgeMethods: KnowledgeMethods = {
  async recordWorkLog(this: AgentApi, input: WorkLogInput, bypassConfirm = false, meta?: WriteMeta) {
    const now = new Date();
    // 重放用挂起时固化的日期与路径：跨零点采纳必须写回挂起那天的日志。
    const date = meta?.date && isValidDateKey(meta.date) ? meta.date : dateKey(now);
    const log: WorkLogRecord = {
      id: `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      date,
      time: meta?.logTime ?? hhmm(now),
      agent: String(input.agent || "agent").slice(0, 40),
      task: String(input.task || "").trim(),
      summary: String(input.summary || "").trim(),
      decisions: String(input.decisions || "").trim(),
      files: Array.isArray(input.files) ? input.files.map(String) : [],
      learnings: String(input.learnings || "").trim(),
      openQuestions: String(input.openQuestions || "").trim(),
      tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).replace(/^#/, "")) : [],
    };
    const folder = normalizeFolder(this.plugin.store.settings.workLogFolder);
    const path = meta?.path ?? (folder ? `${folder}/${log.date}.md` : `${log.date}.md`);
    log.vaultPath = path;
    const logExists = this.vault.getAbstractFileByPath(path) instanceof TFile;
    this.assertPathAllowed(path, logExists ? "patch" : "create");

    const block = [
      `## ${log.time} · ${log.agent}`,
      "",
      `> [!summary] ${t("任务")}`,
      `> ${log.task || "—"}`,
      "",
      `**${t("完成了什么")}**`,
      log.summary || "—",
      "",
      ...(log.decisions ? [`> [!tip] ${t("关键决策")}`, `> ${log.decisions}`, ""] : []),
      ...(log.files.length ? [`> [!example] ${t("涉及文件")}`, ...log.files.map((item) => `> - \`${item}\``), ""] : []),
      ...(log.learnings ? [`> [!note] ${t("学到的东西")}`, `> ${log.learnings}`, ""] : []),
      ...(log.openQuestions ? [`> [!question] ${t("待确认")}`, `> ${log.openQuestions}`, ""] : []),
      log.tags.length ? tf("标签：{tags}", { tags: log.tags.map((tag) => `#${tag}`).join(" ") }) : "",
      "",
    ].join("\n");

    if (!bypassConfirm && needsReview(this.plugin.store.settings, path, meta)) {
      const abstract = this.vault.getAbstractFileByPath(path);
      const exists = abstract instanceof TFile;
      const previous = exists ? await this.vault.read(abstract) : "";
      const preview = exists ? previous : `# ${t("工作日志")} ${log.date}\n\n`;
      return this.holdForConfirm(
        "record_work_log", path, "worklog", { input, path, date: log.date, logTime: log.time }, previous,
        `${preview.trimEnd()}\n\n${block}`, meta
      );
    }

    await ensureFolder(this.vault, folder);
    const abstract = this.vault.getAbstractFileByPath(path);
    const existed = abstract instanceof TFile;
    this.plugin.tracker.markAgentWrite(path);
    if (existed) {
      await this.vault.process(abstract, (current) => {
        meta?.checkBase?.(current, `${current.trimEnd()}\n\n${block}`);
        this.backupNote(path, current, meta);
        return `${current.trimEnd()}\n\n${block}`;
      });
    } else {
      meta?.checkBase?.(null, `# ${t("工作日志")} ${log.date}\n\n${block}`);
      await this.vault.create(path, `# ${t("工作日志")} ${log.date}\n\n${block}`);
    }
    this.plugin.store.updateDay(log.date, (day) => { day.aiWordsAdded += countWords(block); });
    this.plugin.store.addWorkLog(log);
    return log;
  },

  async addKnowledge(this: AgentApi, input: KnowledgeInput, bypassConfirm = false, meta?: WriteMeta) {
    let options: ReturnType<typeof parseKnowledgeTemplateOptions>;
    try { options = parseKnowledgeTemplateOptions({ ...input }); }
    catch (error) {
      if (error instanceof KnowledgeTemplateError) throw new ApiError("INVALID_INPUT", error.message, 400);
      throw error;
    }
    const enhanced = options.template !== undefined && options.template !== "default";
    if (enhanced) {
      const inline = (v: unknown, max: number): boolean => typeof v === "string" && v.length <= max &&
        // eslint-disable-next-line no-control-regex -- restrict frontmatter/inline fields to a single printable line
        !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(v);
      if (!inline(input.title, 200) || !input.title.trim() || typeof input.content !== "string" || !input.content.trim() || input.content.length > 128 * 1024 ||
          ![input.agent, input.source, input.category].every((v) => v === undefined || inline(v, 2048)) ||
          ![input.tags, input.links].every((vs) => vs === undefined || (Array.isArray(vs) && vs.length <= 64 && vs.every((v) => inline(v, 256))))) {
        throw new ApiError("INVALID_INPUT", "Invalid or oversized knowledge content or metadata", 400);
      }
    }
    const title = String(input.title || t("未命名笔记")).trim();
    const safeTitle = title.replace(/[\\/:*?"<>|#[\]]/g, "-").slice(0, 80) || t("未命名笔记");
    const base = normalizeFolder(this.plugin.store.settings.knowledgeFolder);
    const categories = this.categories();
    const tags = Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).replace(/^#/, "")) : [];
    const links = Array.isArray(input.links) ? input.links.map(String) : [];
    const agent = fmScalar(String(input.agent || "agent").replace(/[:#]/g, "-"));
    const requestedCategory = String(input.category ?? "").trim();
    const invalidCategory = requestedCategory.length > 0 && !isSafePathSegmentName(requestedCategory);
    if (invalidCategory) {
      this.plugin.store.logDiagnostic("security", tf("addKnowledge 拒绝了非法分类：{category}", { category: requestedCategory }));
    }
    const category =
      (invalidCategory ? "" : requestedCategory) ||
      (tags.length || String(input.content ?? "").length > 0
        ? this.inferCategory(title, String(input.content ?? ""), tags)
        : categories[0]) ||
      t("未分类");
    // 绝对路径、盘符、反斜杠与 . / .. 段一律拒绝：不把越界写法静默改写成别的目录
    // （normalizeFolder 会剥前导斜杠、解析 ..，但这里要明确报错而不是悄悄换目标）。
    const rawSub = String(input.folder ?? "");
    if (
      rawSub.includes("\\") ||
      rawSub.startsWith("/") ||
      /^[A-Za-z]:/.test(rawSub) ||
      rawSub.split("/").some((part) => part === "." || part === "..")
    ) {
      throw new ApiError("FORBIDDEN", t("知识笔记目标路径不合法"), 403);
    }
    const sub = normalizeFolder(rawSub).split("/").filter((part) => part && part !== "." && part !== "..").join("/");
    const folder = [base, category, sub].filter(Boolean).join("/");
    this.assertPathAllowed(folder ? `${folder}/placeholder.md` : "placeholder.md", "create");

    const today = meta?.date && isValidDateKey(meta.date) ? meta.date : dateKey(new Date());
    let fileName = `${today}-${safeTitle}.md`;
    let path = folder ? `${folder}/${fileName}` : fileName;
    let counter = 2;
    // 重放用挂起时固化的路径：跨零点采纳不能改成第二天的文件名，也不能撞上期间新建的同名笔记。
    if (!meta?.path) {
      while (this.vault.getAbstractFileByPath(path)) {
        fileName = `${today}-${safeTitle}-${counter}.md`;
        path = folder ? `${folder}/${fileName}` : fileName;
        counter += 1;
      }
    } else {
      path = meta.path;
    }
    const safePath = safeAgentPath(path, this.vault.configDir ?? "");
    if (safePath !== path) throw new ApiError("FORBIDDEN", t("知识笔记目标路径不合法"), 403);
    this.assertPathAllowed(safePath, "create");
    path = safePath;

    let pattern: string | undefined;
    if (options.templatePath) {
      const tp = safeAgentPath(options.templatePath, this.vault.configDir ?? "");
      if (tp !== options.templatePath) throw new ApiError("FORBIDDEN", "Non-canonical template path", 403);
      this.assertPathAllowed(tp, "read");
      const templateFile = this.vault.getAbstractFileByPath(tp);
      if (!(templateFile instanceof TFile)) throw new ApiError("NOT_FOUND", "Markdown template not found", 404);
      if (templateFile.stat?.size > MAX_TEMPLATE_BYTES) throw new ApiError("INVALID_INPUT", "Template exceeds 64 KiB", 400);
      pattern = await this.vault.read(templateFile);
      if (pattern.length > MAX_TEMPLATE_BYTES || new TextEncoder().encode(pattern).length > MAX_TEMPLATE_BYTES) throw new ApiError("INVALID_INPUT", "Template exceeds 64 KiB", 400);
    }
    const frontmatter = enhanced ? [
      "---", `date: ${today}`, "type: knowledge", "source: agent", "sediment_status: draft",
      `sediment_template: ${options.template}`, "sediment_confidence: unverified",
      ...(options.templatePath && pattern !== undefined ? [
        `sediment_template_path: ${JSON.stringify(options.templatePath)}`, `sediment_template_sha256: ${contentHash(pattern)}`,
      ] : []),
      `category: ${JSON.stringify(category)}`, `agent: ${JSON.stringify(agent)}`,
      ...(input.source ? [`origin: ${JSON.stringify(input.source)}`] : []),
      `tags: ${JSON.stringify(tags)}`, `links: ${JSON.stringify(links)}`, "---",
    ].join("\n") : [
      "---", `date: ${today}`, "type: knowledge", "source: agent", "sediment_status: draft",
      `category: ${fmScalar(category)}`, `agent: ${fmScalar(agent)}`,
      ...(input.source ? [`origin: ${fmScalar(String(input.source).replace(/[:#]/g, "-"))}`] : []),
      tags.length ? "tags:" : "tags: []", ...tags.map((tag) => `  - ${fmScalar(tag)}`),
      links.length ? "links:" : "links: []", ...links.map((link) => `  - "${fmScalar(link).replace(/"/g, '\\"')}"`),
      "---",
    ].join("\n");

    const body = String(input.content || "").trim();
    const firstLine = body.split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? "";
    const summary = firstLine.replace(/^[#>\-*0-9.\s]+/, "").slice(0, 120) || "—";
    let structuredDoc = "";
    if (enhanced) {
      try {
        if (links.some((link) => /[[\]|]/.test(link))) throw new KnowledgeTemplateError("Invalid internal link target");
        const structured = renderKnowledgeSections(options, title, body, input.source ?? "", pattern);
        structuredDoc = [frontmatter, "", `# ${title}`, "", structured, "",
          ...(links.length ? [`## ${t("关联与来源")}`, ...links.map((link) => `- [[${link}]]`), ""] : []),
          knowledgeProvenance(input.source ?? ""), ""].join("\n");
        assertPassiveKnowledge(structuredDoc);
      }
      catch (error) {
        if (error instanceof KnowledgeTemplateError) throw new ApiError("INVALID_INPUT", error.message, 400);
        throw error;
      }
    }
    const doc = enhanced ? structuredDoc : [
      frontmatter, "", `# ${title}`, "", `> [!abstract] ${t("速览")}`, `> ${summary}`, "",
      `## ${t("正文")}`, "", body || "—", "",
      `## ${t("关联与来源")}`,
      ...(input.source ? [`- ${tf("来源：{value}", { value: `\`${String(input.source)}\`` })}`] : []),
      ...(links.length ? links.map((link) => `- ${tf("关联：{value}", { value: `[[${link}]]` })}`) : [`- ${tf("关联：{value}", { value: "—" })}`]),
      "", `## ${t("标签")}`, tags.length ? tags.map((tag) => `#${tag}`).join(" ") : "—", "",
      "---", `> [!info]- ${t("沉淀信息")}`,
      `> ${tf("由 {agent} 于 {date} 写入 · Sediment", { agent: `**${agent}**`, date: today })}`, "",
    ].join("\n");

    if (options.templatePath) this.assertPathAllowed(options.templatePath, "read");
    this.assertPathAllowed(path, "create");
    if (!bypassConfirm && needsReview(this.plugin.store.settings, path, meta)) {
      // 固化路径与日期：跨零点采纳必须写回挂起时算好的文件名，不能按当前时间重算。
      return { ...this.holdForConfirm("add_knowledge", path, "knowledge", { input, path, date: today }, "", doc, meta), path };
    }
    // Reject drift before creating folders, then recheck the task evidence/permissions after the async folder operation.
    meta?.checkBase?.(null, doc);
    await ensureFolder(this.vault, folder);
    if (options.templatePath) this.assertPathAllowed(options.templatePath, "read");
    this.assertPathAllowed(path, "create");
    meta?.checkBase?.(null, doc);
    this.plugin.tracker.markAgentWrite(path);
    await this.vault.create(path, doc);
    this.plugin.store.updateDay(today, (day) => { day.aiWordsAdded += countWords(doc); });
    return {
      path,
      ...(invalidCategory ? { note: t("category 含路径分隔符，非法值已被忽略，笔记已回退到默认分类") } : {}),
    };
  },
};
