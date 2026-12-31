#!/usr/bin/env node
/**
 * Sediment MCP stdio bridge.
 * 暴露任务型工具和只读工作区聚合入口；旧细粒度工具名不再保留。
 */

import process from "node:process";
import http from "node:http";
import https from "node:https";

const BASE = process.env.SEDIMENT_URL || "http://127.0.0.1:27123";
const TOKEN = process.env.SEDIMENT_TOKEN || "";

/** HTTP 请求超时与响应体/stdin 缓冲上限，防止挂死与无界内存增长。 */
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_CHARS = 8 * 1024 * 1024;
const MAX_STDIN_BUFFER_CHARS = 1024 * 1024;

const TOOLS = [
  {
    name: "get_daily_context",
    description: "获取今日状态、最近工作日志、速记、笔记和 Agent 待办。",
    inputSchema: { type: "object", properties: { days: { type: "number", description: "回溯天数，默认 7" } } },
  },
  {
    name: "get_active_context",
    description: "获取当前笔记、选中文本、光标行和光标段落。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_notes",
    description: "全文或本地语义检索笔记。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", description: "最多返回条数，默认 10" },
        mode: { type: "string", enum: ["text", "semantic"], description: "默认 text" },
      },
      required: ["query"],
    },
  },
  {
    name: "list_notes",
    description: "列出笔记，可按文件夹过滤。",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string" },
        limit: { type: "number", description: "最多返回条数，默认 50" },
      },
    },
  },
  {
    name: "read_note",
    description: "读取指定笔记全文或只读元数据。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        metadataOnly: { type: "boolean", description: "只返回 frontmatter、标签、标题大纲和链接" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_note",
    description: "统一写入笔记：create、append 或 overwrite。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        action: { type: "string", enum: ["create", "append", "overwrite"], description: "默认 create" },
        changeSetId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Unique task ID shared by related edits for human review" },
        rationale: { type: "string", maxLength: 500, description: "Why this edit is needed, including source notes" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "patch_note",
    description: "按标题或文本片段局部修改，支持预览、版本冲突和快照。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        heading: { type: "string" },
        find: { type: "string" },
        content: { type: "string" },
        mode: { type: "string", enum: ["replace", "append", "prepend"] },
        operation: {
          type: "string",
          enum: ["append_under_heading", "prepend_under_heading", "replace_block", "update_frontmatter"],
        },
        index: { type: "number" },
        ifMatch: { type: "string" },
        expectedMtime: { type: "number" },
        dryRun: { type: "boolean" },
        changeSetId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Unique task ID shared by related edits for human review" },
        rationale: { type: "string", maxLength: 500, description: "Why this edit is needed, including source notes" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "add_memo",
    description: "记一条速记，可关联待办来源。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        sourcePath: { type: "string" },
        sourceLine: { type: "number" },
        changeSetId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Unique task ID shared by related edits for human review" },
        rationale: { type: "string", maxLength: 500, description: "Why this edit is needed, including source notes" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "add_knowledge",
    description: "沉淀知识笔记、选择场景模板、分类、标签和关联来源。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string" },
        category: { type: "string" },
        folder: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        agent: { type: "string" },
        source: { type: "string" },
        links: { type: "array", items: { type: "string" } },
        template: { type: "string", enum: ["default", "concept", "research", "guide", "decision", "project", "custom"],
          description: "省略时沿用原知识笔记样式；模板选择不影响分类。" },
        templatePath: { type: "string", minLength: 1, maxLength: 512,
          description: "仅 custom 使用，必填。库内可读取的 Markdown 模板路径。" },
        sections: { type: "object", maxProperties: 12, propertyNames: { pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" },
          additionalProperties: { type: "string", maxLength: 8192 },
          description: "可选场景字段（总长度≤32768），按模板使用，如 research 的 question、findings、evidence、openQuestions。" },
        changeSetId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Unique task ID shared by related edits for human review" },
        rationale: { type: "string", maxLength: 500, description: "Why this edit is needed, including source notes" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "record_work_log",
    description: "记录 Agent 工作日志、决策、涉及文件、学习和待确认事项。",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string" },
        task: { type: "string" },
        summary: { type: "string" },
        decisions: { type: "string" },
        learnings: { type: "string" },
        openQuestions: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        tags: { type: "array", items: { type: "string" } },
        changeSetId: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,64}$", description: "Unique task ID shared by related edits for human review" },
        rationale: { type: "string", maxLength: 500, description: "Why this edit is needed, including source notes" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["task", "summary"],
    },
  },
  {
    name: "manage_tasks",
    description: "管理原生待办和持久 Agent 任务；claim / submit / checkpoint 需要 revision、commandId、runId、leaseToken，complete_agent 是 submit 的旧名称。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "complete", "delegate", "snapshot", "claim", "complete_agent", "submit", "status", "mine", "checkpoint"] },
        scope: { type: "string", enum: ["today", "overdue", "all", "agent"] },
        id: { type: "string" },
        revision: { type: "integer", minimum: 0 },
        commandId: { type: "string" },
        runId: { type: "string" },
        leaseToken: { type: "string", description: "客户端生成并保管随机 32 字节十六进制租约凭据，不得记录到笔记" },
        checkpoint: { type: "string", description: "外部执行器的非秘密 checkpoint 引用，不含会话内容" },
        path: { type: "string" },
        line: { type: "number" },
        resultPath: { type: "string" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "get_workspace_state",
    description: "按需聚合只读高级状态：统计、图谱、番茄钟、周复盘、调用活动、工作日志或分类。",
    inputSchema: {
      type: "object",
      properties: {
        sections: {
          type: "array",
          items: {
            type: "string",
            enum: ["stats", "graph", "pomodoro", "weekly_review", "tool_activity", "work_logs", "categories"],
          },
          description: "留空时返回 today、stats、pomodoro、work_logs、categories 和 tool_activity",
        },
        path: { type: "string", description: "graph section 使用的笔记路径" },
        types: { type: "string", description: "graph 类型，默认 outgoing,backlinks,tags" },
        days: { type: "number", description: "stats/work_logs 回溯天数" },
        date: { type: "string", description: "weekly_review 锚定日期 YYYY-MM-DD" },
        limit: { type: "number", description: "tool_activity 或 work_logs 数量上限" },
      },
    },
  },
  {
    name: "manage_changes",
    description: "统一审查 Agent 修改：list 或 revert。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "revert"] },
        snapshotId: { type: "string" },
        limit: { type: "number" },
        idempotencyKey: {
          type: "string",
          description: "可选幂等键；同键重放返回首次结果，不重复落盘",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "get_change_timeline",
    description: "只读审计时间线：合并 Agent 调用、待审写入、审批决定与快照，可按 agent / 路径过滤。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "最多返回条数，默认 50" },
        agent: { type: "string", description: "按客户端名过滤" },
        path: { type: "string", description: "按目标路径子串过滤" },
      },
    },
  },
  {
    name: "get_pending_status",
    description: "查询待审写入现在怎样了：pending / approved / rejected / stale；可按 id 查单条，省略则列出最近条目。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "待审写入 id；省略则返回最近条目" },
        limit: { type: "number", description: "最多返回条数，默认 50" },
      },
    },
  },
];

/** 带 HTTP 语义（业务错误码 + 状态码）的错误，供 tools/call 的 isError 文本透出。 */
function httpError(message, code, status) {
  const error = new Error(message);
  if (code !== undefined && code !== null) error.code = String(code);
  if (status !== undefined && status !== null) error.status = Number(status);
  return error;
}

/** 把错误格式化成 isError 文本；有 code/status 时追加，避免语义在桥接层丢失。 */
function formatError(error) {
  const parts = [];
  if (error?.code !== undefined) parts.push(`code=${error.code}`);
  if (error?.status !== undefined && !Number.isNaN(Number(error.status))) parts.push(`status=${error.status}`);
  const message = error?.message ?? String(error);
  return parts.length > 0 ? `Error: ${message} (${parts.join(", ")})` : `Error: ${message}`;
}

function request(url, method, payload, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const body = payload === undefined ? null : JSON.stringify(payload);
    const headers = { ...extraHeaders };
    if (body) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(body);
    }
    const req = transport.request(url, { method, headers }, (res) => {
      let raw = "";
      let oversized = false;
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > MAX_RESPONSE_CHARS) {
          oversized = true;
          req.destroy(new Error(`响应体过大（上限 ${MAX_RESPONSE_CHARS} 字符）`));
        }
      });
      res.on("end", () => {
        if (oversized) return;
        let data;
        try { data = JSON.parse(raw); } catch { data = raw; }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
        // 保留 HTTP 状态码与业务错误码：只回一句文本会让 Agent 分不清 400/403/409。
        else reject(httpError(data?.error || `HTTP ${res.statusCode}`, data?.code, res.statusCode));
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error(`请求超时（${REQUEST_TIMEOUT_MS / 1000}s）：${url.pathname}`));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function call(path, params = {}, method = "GET", extraHeaders = {}) {
  // 令牌缺失与令牌错误分开提示：缺失是配置问题，401 才是令牌不匹配。
  if (!TOKEN) {
    throw new Error("缺少令牌：请设置 SEDIMENT_TOKEN 环境变量（插件设置 → Agent 接入可复制）");
  }
  const url = new URL(path, BASE);
  url.searchParams.set("agent", process.env.AGENT_NAME || "");
  // 令牌只走 Authorization 头，不再放查询串（会落入日志/代理缓存）。
  const headers = { Authorization: `Bearer ${TOKEN}`, ...extraHeaders };
  if (method === "POST") return request(url, method, params, headers);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  return request(url, method, undefined, headers);
}

/** 运行时再校验声明里的枚举与隐式必填：MCP 客户端不一定遵守 inputSchema。 */
function validateArgs(tool, args) {
  for (const [key, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
    const value = args[key];
    if (value === undefined) continue;
    // 显式传 null 属于非法值（如 search_notes.mode=null），不能静默回退到默认行为。
    if (value === null) {
      throw new Error(`参数 ${key} 不支持：null`);
    }
    if (schema.enum && !schema.enum.includes(value)) {
      throw new Error(`参数 ${key} 不支持：${String(value)}（可选：${schema.enum.join(", ")}）`);
    }
    if (schema.items?.enum && Array.isArray(value)) {
      const unsupported = value.filter((item) => !schema.items.enum.includes(item));
      if (unsupported.length > 0) {
        throw new Error(
          `参数 ${key} 含不支持的值：${unsupported.join(", ")}（可选：${schema.items.enum.join(", ")}）`
        );
      }
    }
  }
  // 动作型工具的部分参数组合是隐式必填，inputSchema 无法表达。
  if (tool.name === "manage_tasks") {
    if (
      (args.action === "complete" || args.action === "delegate") &&
      (typeof args.path !== "string" || args.path === "" || typeof args.line !== "number")
    ) {
      throw new Error(`manage_tasks.${args.action} 需要 path 与 line`);
    }
    if (["claim", "submit", "complete_agent", "checkpoint"].includes(args.action) && (typeof args.id !== "string" || args.id === "")) {
      throw new Error(`manage_tasks.${args.action} 需要 id`);
    }
    if (["claim", "submit", "complete_agent", "checkpoint"].includes(args.action)
        && (!Number.isSafeInteger(args.revision) || args.revision < 0 || !args.commandId || !args.runId || !/^[a-fA-F0-9]{64}$/.test(args.leaseToken ?? ""))) {
      throw new Error("manage_tasks requires revision, commandId, runId, random 32-byte hex leaseToken");
    }
    if (args.action === "mine" && (!args.runId || !/^[a-fA-F0-9]{64}$/.test(args.leaseToken ?? ""))) throw new Error("manage_tasks.mine requires runId and leaseToken");
  }
  if (tool.name === "manage_changes" && args.action === "revert" && (typeof args.snapshotId !== "string" || args.snapshotId === "")) {
    throw new Error("manage_changes.revert 需要 snapshotId");
  }
  if (tool.name === "add_knowledge") validateKnowledgeArgs(args, tool.inputSchema.properties);
  assertSafePathArgs(tool.name, args);
}

/** Standalone MCP checks request shapes; the plugin validates template-specific rules and Vault access. */
function validateKnowledgeArgs(args, properties) {
  if (typeof args.title !== "string" || !args.title.trim() || typeof args.content !== "string") {
    throw new Error("add_knowledge 需要非空的 title 字符串和 content 字符串");
  }
  const templatePath = args.templatePath;
  if (args.template === "custom") {
    if (typeof templatePath !== "string" || !templatePath.trim() || templatePath.length > properties.templatePath.maxLength) {
      throw new Error("add_knowledge.custom 需要合法的 templatePath");
    }
  } else if (templatePath !== undefined) {
    throw new Error("templatePath 只适用于 custom 模板");
  }
  const sections = args.sections;
  if (sections === undefined) return;
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
    throw new Error("sections 必须是对象");
  }
  const schema = properties.sections;
  const entries = Object.entries(sections);
  if (entries.length > schema.maxProperties || entries.length > 0 && (args.template === undefined || args.template === "default")) {
    throw new Error("sections 数量超限或模板不支持场景字段");
  }
  const sectionKey = new RegExp(schema.propertyNames.pattern);
  let total = 0;
  for (const [key, value] of entries) {
    if (!sectionKey.test(key) || key === "constructor" || key === "prototype" ||
        typeof value !== "string" || value.length > schema.additionalProperties.maxLength) {
      throw new Error("sections 含非法字段名、类型或长度");
    }
    total += value.length;
  }
  if (total > 32768) throw new Error("sections 总长度超过32768");
}

/** 路径类参数在桥接侧先挡明显越界写法（后端仍做权威校验，这里是纵深防御）。
 *  与后端 safeAgentPath 同口径：先归一化（反斜杠转正斜杠、剥前导斜杠、合并重复斜杠）再校验；
 *  get_change_timeline 的 path 是子串过滤条件而非真实路径，不参与路径校验。 */
function assertSafePathArgs(toolName, args) {
  const keys = toolName === "get_change_timeline"
    ? ["sourcePath", "resultPath"]
    : ["path", "folder", "snapshotId", "sourcePath", "resultPath"];
  if (toolName === "add_knowledge") keys.push("templatePath");
  for (const key of keys) {
    const value = args[key];
    if (typeof value !== "string" || value === "") continue;
    const normalized = value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
    if (
      value.includes("\0") ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.split("/").includes("..")
    ) {
      throw new Error(`非法路径参数 ${key}：${value}`);
    }
  }
}

// Discover the active vault's modules on each list request. The HTTP layer
// checks every operation too, including calls from clients with stale schemas.
async function availableTools() {
  let modules;
  try { modules = (await call("/health")).modules; }
  catch { return TOOLS; } // Older servers or offline discovery.
  if (!Array.isArray(modules)) return TOOLS;
  const active = new Set(modules);
  const required = {
    get_daily_context: ["memo", "logs", "stats", "agentTasks"],
    add_memo: ["memo"], record_work_log: ["logs"], manage_tasks: ["tasks"],
  };
  const tools = TOOLS.filter(tool => (required[tool.name] ?? []).every(key => active.has(key)))
    .map(tool => JSON.parse(JSON.stringify(tool)));
  for (const tool of tools) {
    const props = tool.inputSchema.properties;
    if (active.has("agentTasks") && ["write_note", "patch_note", "add_memo", "add_knowledge", "record_work_log", "manage_tasks"].includes(tool.name)) {
      props.taskBinding = { type: "object", description: "Optional task fencing context for note operations", required: ["taskId", "commandId", "revision", "runId", "leaseToken"],
        properties: { taskId: { type: "string" }, commandId: { type: "string" }, revision: { type: "integer" }, runId: { type: "string" }, leaseToken: { type: "string" } } };
    }
    if (tool.name === "search_notes" && !active.has("semantic")) {
      tool.description = "全文检索笔记。";
      props.mode.enum = ["text"];
    }
    if (tool.name === "manage_tasks" && !active.has("agentTasks")) {
      tool.description = "管理待办：list、complete、snapshot。";
      props.action.enum = ["list", "complete", "snapshot"];
      props.scope.enum = ["today", "overdue", "all"];
    }
    if (tool.name === "get_workspace_state") {
      const deps = { stats: "stats", pomodoro: "focus", weekly_review: "logs", work_logs: "logs" };
      props.sections.items.enum = props.sections.items.enum.filter(key => !deps[key] || active.has(deps[key]));
      tool.description = "查询当前启用的工作区数据。";
      props.sections.description = props.sections.items.enum.join(", ");
    }
  }
  return tools;
}

async function dispatch(name, args) {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`未知工具：${name}`);
  const missing = (tool.inputSchema.required ?? []).filter(
    (key) => args[key] === undefined || args[key] === null || args[key] === ""
  );
  if (missing.length > 0) throw new Error(`缺少必填参数：${missing.join(", ")}`);
  validateArgs(tool, args);

  // 可选幂等键：只对写请求生效，透传为 Idempotency-Key 头，供插件侧去重重放。
  const idemHeaders =
    typeof args.idempotencyKey === "string" && args.idempotencyKey !== ""
      ? { "Idempotency-Key": args.idempotencyKey }
      : {};

  const review = { changeSetId: args.changeSetId, rationale: args.rationale, taskBinding: args.taskBinding };
  switch (name) {
    case "get_daily_context":
      return call("/context", { days: args.days ?? 7 });
    case "get_active_context":
      return call("/active-context");
    case "search_notes":
      return call(args.mode === "semantic" ? "/semantic-search" : "/search", {
        q: args.query ?? "",
        query: args.query ?? "",
        limit: args.limit ?? 10,
      });
    case "list_notes":
      return call("/notes", { folder: args.folder ?? "", limit: args.limit ?? 50 });
    case "read_note":
      return args.metadataOnly
        ? call("/note-metadata", { path: args.path })
        : call("/note", { path: args.path });
    case "write_note":
      return call("/note", { ...review, path: args.path, content: args.content, mode: args.action ?? "create" }, "POST", idemHeaders);
    case "patch_note":
      return call("/patch-note", { ...review,
        path: args.path,
        heading: args.heading ?? "",
        find: args.find ?? "",
        content: args.content,
        mode: args.mode ?? "replace",
        operation: args.operation,
        index: args.index,
        ifMatch: args.ifMatch ?? "",
        expectedMtime: args.expectedMtime,
        dryRun: args.dryRun === true,
      }, "POST", idemHeaders);
    case "add_memo":
      return call("/memo", { ...review,
        text: args.text,
        tags: args.tags ?? [],
        sourcePath: args.sourcePath ?? "",
        sourceLine: args.sourceLine ?? 0,
      }, "POST", idemHeaders);
    case "add_knowledge":
      return call("/knowledge", { ...review,
        title: args.title,
        content: args.content,
        category: args.category ?? "",
        folder: args.folder ?? "",
        tags: args.tags ?? [],
        agent: args.agent ?? "",
        source: args.source ?? "",
        links: args.links ?? [],
        template: args.template,
        templatePath: args.templatePath,
        sections: args.sections,
      }, "POST", idemHeaders);
    case "record_work_log":
      return call("/worklog", { ...review,
        agent: args.agent ?? "",
        task: args.task,
        summary: args.summary,
        decisions: args.decisions ?? "",
        learnings: args.learnings ?? "",
        openQuestions: args.openQuestions ?? "",
        files: args.files ?? [],
        tags: args.tags ?? [],
      }, "POST", idemHeaders);
    case "manage_tasks":
      switch (args.action) {
        case "list": return call("/tasks", { scope: args.scope ?? "all" });
        case "complete": return call("/tasks/complete", { path: args.path, line: args.line, taskBinding: args.taskBinding }, "POST", idemHeaders);
        case "delegate": return call("/tasks/delegate", { path: args.path, line: args.line, taskBinding: args.taskBinding }, "POST", idemHeaders);
        case "snapshot": return call("/tasks/snapshot", { taskBinding: args.taskBinding }, "POST", idemHeaders);
        case "status": return call("/agent-task/status", { id: args.id });
        case "mine": return call("/agent-task/status", { runId: args.runId }, "GET", { "X-Task-Lease": args.leaseToken });
        case "claim": case "submit": case "complete_agent": case "checkpoint": {
          const route = args.action === "claim" ? "claim" : args.action === "checkpoint" ? "checkpoint" : "complete";
          return call("/agent-task/" + route, { id: args.id, revision: args.revision, commandId: args.commandId, runId: args.runId, leaseToken: args.leaseToken, resultPath: args.resultPath, checkpoint: args.checkpoint }, "POST", idemHeaders);
        }
      }
      throw new Error("manage_tasks.action 无效");
    case "get_workspace_state":
      {
        const schema = (await availableTools()).find(item => item.name === name);
        const allowed = new Set(schema.inputSchema.properties.sections.items.enum);
        const requested = Array.isArray(args.sections)
          ? args.sections.filter((section) => allowed.has(section))
          : ["stats", "pomodoro", "tool_activity", "work_logs", "categories"];
        const sections = [...new Set(requested)].filter(section => allowed.has(section));
        const state = {};
        const reads = [];
        // 单段失败不拖垮整个聚合：把错误留在该段，其余正常返回。
        const collect = (key, promise) => {
          reads.push(
            promise
              .then((value) => { state[key] = value; })
              .catch((error) => { state[key] = { error: error.message }; })
          );
        };

        if (sections.includes("stats")) {
          collect("stats", call("/stats", { days: args.days ?? 30 }));
        }
        if (sections.includes("graph")) {
          if (!args.path) {
            state.graph = { skipped: true, reason: "graph 需要 path 参数" };
          } else {
            collect("graph", call("/graph", { path: args.path, types: args.types ?? "outgoing,backlinks,tags" }));
          }
        }
        if (sections.includes("pomodoro")) {
          collect("pomodoro", call("/pomodoro"));
        }
        if (sections.includes("weekly_review")) {
          collect("weeklyReview", call("/review", { date: args.date ?? "" }));
        }
        if (sections.includes("tool_activity")) {
          collect("toolActivity", call("/activity"));
        }
        if (sections.includes("work_logs")) {
          collect("workLogs", call("/worklogs", { days: args.days ?? 7 }));
        }
        if (sections.includes("categories")) {
          collect("categories", call("/categories"));
        }

        await Promise.all(reads);
        return state;
      }
    case "manage_changes":
      if (args.action === "list") return call("/agent/audit", { limit: args.limit ?? 20 });
      if (args.action === "revert") return call("/agent/revert", { snapshotId: args.snapshotId }, "POST", idemHeaders);
      throw new Error("manage_changes.action 无效");
    case "get_change_timeline":
      return call("/change-timeline", {
        limit: args.limit ?? 50,
        agent: args.agent ?? "",
        path: args.path ?? "",
      });
    case "get_pending_status":
      // id 省略时由插件侧返回列表；单条越权/未知 id 由插件侧返回 403/404 并原样透出。
      return call("/pending", { id: args.id, limit: args.limit ?? 50 });
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

async function handle(message) {
  if (message.id === undefined) return;
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "sediment", version: "2.1.0" },
        },
      });
      break;
    case "tools/list":
      send({ jsonrpc: "2.0", id, result: { tools: await availableTools() } });
      break;
    case "tools/call":
      try {
        const data = await dispatch(params?.name, params?.arguments ?? {});
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
          },
        });
      } catch (error) {
        send({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: formatError(error) }], isError: true },
        });
      }
      break;
    case "ping":
      send({ jsonrpc: "2.0", id, result: {} });
      break;
    default:
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  if (buffer.length > MAX_STDIN_BUFFER_CHARS) {
    process.stderr.write("sediment-mcp: stdin 缓冲超过 1MB 上限，断开连接\n");
    process.exit(1);
  }
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      // 畸形 JSON 说明流已不可信：记诊断（stderr）后断开，不再静默吞掉。
      process.stderr.write(`sediment-mcp: 畸形 JSON 输入，断开连接：${error.message}\n`);
      process.exit(1);
    }
    void handle(message).catch((error) => {
      // stdout 已关闭（EPIPE）等极端情况：记 stderr，避免 unhandled rejection 直接杀掉桥接。
      process.stderr.write(`sediment-mcp: 处理消息失败：${error?.message ?? error}\n`);
    });
  }
});
