/** Declarative knowledge cards. Only the literal placeholders below are expanded (one pass). */
import { getLocale } from "../i18n";

const shapes = {
  concept: { definition: ["定义", "Definition"], principles: ["原理", "Principles"], examples: ["示例", "Examples"], related: ["相关概念", "Related concepts"] },
  research: { question: ["研究问题", "Research question"], findings: ["研究发现", "Findings"], evidence: ["依据", "Evidence"], openQuestions: ["待验证事项", "Open questions"] },
  guide: { prerequisites: ["前置条件", "Prerequisites"], steps: ["操作步骤", "Steps"], troubleshooting: ["排错", "Troubleshooting"] },
  decision: { context: ["背景", "Context"], options: ["备选方案", "Options"], decision: ["决定", "Decision"], rationale: ["理由", "Rationale"] },
  project: { goal: ["目标", "Goal"], progress: ["进展", "Progress"], decisions: ["关键决定", "Decisions"], nextSteps: ["下一步", "Next steps"] },
} as const;

export type KnowledgeTemplate = "default" | keyof typeof shapes | "custom";
export interface KnowledgeTemplateOptions {
  template?: KnowledgeTemplate;
  templatePath?: string;
  sections?: Record<string, string>;
}
export const MAX_TEMPLATE_BYTES = 65536;
export class KnowledgeTemplateError extends Error {}
const invalid = (s: string): never => { throw new KnowledgeTemplateError(s); };
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const fieldKey = (s: string) => /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(s) && !["constructor", "prototype", "__proto__"].includes(s);

export function parseKnowledgeTemplateOptions(value: Record<string, unknown>): KnowledgeTemplateOptions {
  const { template, templatePath, sections } = value;
  const options: KnowledgeTemplateOptions = {};
  if (template !== undefined) {
    if (typeof template !== "string" || !(template === "default" || template === "custom" || own(shapes, template))) throw new KnowledgeTemplateError("Unsupported knowledge template");
    options.template = template as KnowledgeTemplate;
  }
  if (options.template === "custom") {
    if (typeof templatePath !== "string" || !/\.md$/i.test(templatePath) || templatePath.length > 512 ||
      // eslint-disable-next-line no-control-regex -- reject unsafe path segments across platforms
      /[\\:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(templatePath) ||
      templatePath.split("/").some((p) => !p || p.startsWith(".") || /[. ]$/.test(p))) {
      throw new KnowledgeTemplateError("custom requires a safe vault-relative Markdown templatePath (max 512 characters)");
    }
    options.templatePath = templatePath;
  } else if (templatePath !== undefined) invalid("templatePath requires template=custom");
  if (sections === undefined) return options;
  if (!sections || typeof sections !== "object" || Array.isArray(sections) || ![null, Object.prototype].includes(Object.getPrototypeOf(sections) as typeof Object.prototype | null)) throw new KnowledgeTemplateError("sections must be a plain object");
  const entries = Object.entries(sections);
  if (entries.length > 12) invalid("Too many section fields (maximum 12)");
  let total = 0;
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, val] of entries) {
    const id = options.template ?? "default";
    if (!fieldKey(key) || id === "default" || (id !== "custom" && !own(shapes[id], key))) invalid(`Unsupported field for ${id}: ${key.slice(0, 32)}`);
    if (typeof val !== "string" || val.length > 8192) throw new KnowledgeTemplateError("Section values must be strings of at most 8192 characters");
    total += val.length;
    if (total > 32768) invalid("Combined section values exceed 32768 characters");
    out[key] = val;
  }
  options.sections = out;
  return options;
}

function label(zh: string, en: string): string { return getLocale() === "en" ? en : zh; }

/** Bound before substitution so a repeated large value cannot allocate unbounded output. */
function customBody(template: string, title: string, content: string, source: string, sections: Record<string, string>): string {
  if (template.length > MAX_TEMPLATE_BYTES || new TextEncoder().encode(template).length > MAX_TEMPLATE_BYTES) invalid("Template exceeds 64 KiB");
  const seen = new Set<string>();
  const out: string[] = [];
  let last = 0, length = 0, includesContent = false;
  const push = (part: string) => {
    length += part.length;
    if (length > 192 * 1024) invalid("Rendered template exceeds 192 Ki characters");
    out.push(part);
  };
  const pushLiteral = (part: string) => {
    if (part.includes("{{") || part.includes("}}")) invalid("Malformed template placeholder");
    push(part);
  };
  for (const m of template.matchAll(/{{([^{}\n]{1,64})}}/g)) {
    const offset = m.index;
    pushLiteral(template.slice(last, offset));
    const key = m[1];
    if (key === "title") push(title);
    else if (key === "source") push(source);
    else if (key === "content") { includesContent = true; push(content); }
    else if (key.startsWith("section:") && fieldKey(key.slice(8))) {
      const name = key.slice(8);
      seen.add(name);
      push(own(sections, name) ? sections[name] : "—");
    } else invalid("Unknown template placeholder: " + key);
    last = offset + m[0].length;
  }
  pushLiteral(template.slice(last));
  if (!includesContent) invalid("Custom template must include {{content}}");
  if (Object.keys(sections).some((key) => !seen.has(key))) invalid("Custom template did not use all supplied sections");
  return out.join("");
}

/** Decode only characters meaningful to URI schemes/link delimiters. A Markdown
 * renderer can interpret entity-encoded scheme names and backslash escapes. */
function uriComparable(text: string): string {
  return text.replace(/&#(?:x([0-9a-f]{1,8})|([0-9]{1,10}));?|&(colon|tab|newline);/gi,
    (whole: string, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (named) return named.toLowerCase() === "colon" ? ":" : named.toLowerCase() === "tab" ? "\t" : "\n";
      const n = hex ? parseInt(hex, 16) : Number(dec);
      return n >= 0 && n <= 127 ? String.fromCharCode(n) : whole;
    }).replace(/\\([:[\]()<])/g, "$1");
}

function containsActiveUri(text: string): boolean {
  const normalized = uriComparable(text);
  const activeScheme = /^(?:javascript|vbscript|data|obsidian)$/i;
  // A link destination/reference/autolink can carry an active URI even if the
  // scheme or colon was entity-encoded or contains browser-ignored whitespace.
  for (const match of normalized.matchAll(/(?:\]\(\s*<?|\]:\s*<?|<)\s*([a-z \t\r\n]{1,64}):/gi)) {
    if (activeScheme.test(match[1].replace(/\s/g, ""))) return true;
  }
  // Bare actionable URIs are also blocked, but ordinary labels such as
  // "Raw data: 32 measurements", "JavaScript: an example" are not URI targets.
  return /(?:^|[\s<("'[{])(?:javascript|vbscript|obsidian):(?=\S)/i.test(normalized) ||
    /(?:^|[\s<("'[{])data:(?:[a-z0-9!#$&^_.+%-]+\/[a-z0-9!#$&^_.+%-]+)?(?:;[^,\s]*)?,/i.test(normalized);
}

/** User Markdown is data, not an Obsidian template/plugin program. Reject common active directives
 * rather than copying them into a note that another installed plugin might later evaluate. */
export function assertPassiveKnowledge(text: string): void {
  const withoutHttpAutolinks = text.replace(/<https?:\/\/[^<>\s]+>/gi, "");
  if (/<%|<\/?[a-z][\w:-]*(?=[\s/>])|(?:\x60{3,}|~{3,})[ \t]*(?:dataviewjs|dataview|js-engine|meta-bind(?:-js-view)?)\b|\x60\$?=|!\[/i.test(withoutHttpAutolinks) ||
      containsActiveUri(text)) {
    invalid("Active template syntax or transclusions are not supported");
  }
}

export function renderKnowledgeSections(options: KnowledgeTemplateOptions, title: string, content: string, source: string, markdown?: string): string {
  const id = options.template;
  if (!id || id === "default") throw new KnowledgeTemplateError("Default knowledge uses the legacy renderer");
  const sections = options.sections ?? {};
  const unknownSource = label("未提供来源", "Source not provided");
  let body: string;
  if (id === "custom") {
    if (markdown === undefined) throw new KnowledgeTemplateError("Custom template not loaded");
    body = customBody(markdown, title, content, source || unknownSource, sections);
  } else {
    const fields: Readonly<Record<string, readonly [string, string]>> = shapes[id];
    const blocks = Object.entries(fields).map(([key, names]) => `## ${label(names[0], names[1])}\n\n${sections[key]?.trim() || "—"}`);
    body = [content, ...blocks].join("\n\n");
  }
  return body;
}

export function knowledgeProvenance(source: string): string {
  return [
    `## ${label("来源与可信度", "Source and confidence")}`,
    `- ${label("来源", "Source")}: ${source || label("未提供来源", "Source not provided")}`,
    `- ${label("AI 草稿，未经核验；采纳不等于事实核验。", "AI draft, unverified. Approval is not factual verification.")}`,
  ].join("\n");
}
