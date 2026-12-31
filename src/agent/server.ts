import { assertTaskReceiptReadable, acquireTaskLock, checkTaskGuard, executeTaskAction, parseTaskGuard, taskStatus } from "./task-ledger";
import { features, routeEnabled } from "../modules";
import { Notice } from "obsidian";
import type { SedimentPlugin } from "../main";
import {
  concatBytes,
  constantTimeEqual,
  createHttpServer,
  decodeUtf8,
  sha256Digest,
  type NodeHttpRequest,
  type NodeHttpResponse,
  type NodeHttpServer,
} from "../utils/node";
import { AGENT_API_VERSION, ApiError, type AgentApi } from "./api";
import { KnowledgeTemplateError, parseKnowledgeTemplateOptions } from "./knowledge-templates";
import { idempotencyKey, redactAuditPath, IdempotencyStore } from "./security";
import { t, tf } from "../i18n";
import { logError } from "../utils/log-error";

/**
 * 恒定时间令牌比较：两侧先各自做 SHA-256 摘要（定长，避免长度不等抛异常
 * 与长度侧信道），再用 timingSafeEqual 比较。
 */
export function tokensMatch(supplied: string, expected: string): boolean {
  const a = sha256Digest(String(supplied));
  const b = sha256Digest(String(expected));
  return constantTimeEqual(a, b);
}

/** 读取客户端幂等键：优先 Idempotency-Key 头，其次 body.idempotencyKey；缺省为空串。 */
function readIdempotencyKey(request: NodeHttpRequest, body: Record<string, unknown>): string {
  const header = String(request.headers["idempotency-key"] ?? "").trim();
  const fromBody = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  return (header || fromBody).slice(0, 200);
}

/** 127.0.0.1 上的轻量 HTTP API，供 MCP 桥接与本地脚本调用。 */
export class AgentServer {
  private server: NodeHttpServer | null = null;
  private activeReceipts = new Map<string, string>();
  get listeningPort(): number | null { return this.running?.port ?? null; }

  private running: { enabled: boolean; port: number; token: string } | null = null;
  /** 配置变更串行链：防快速连续改端口/开关时并发 listen → EADDRINUSE。 */
  private settingsChain: Promise<void> = Promise.resolve();
  /** 鉴权失败限速：连续失败次数与锁定截止时间。 */
  private authFailCount = 0;
  private authFailLockUntil = 0;
  private readonly AUTH_FAIL_MAX = 5;
  private readonly AUTH_FAIL_LOCK_MS = 60_000;

  constructor(
    private plugin: SedimentPlugin,
    /** 写入幂等存储；默认 5 分钟窗口、200 条上限。测试可注入假时钟验证超窗口重放。 */
    private readonly idempotency: IdempotencyStore = new IdempotencyStore()
  ) {}

  applySettings(): Promise<void> {
    const next = this.settingsChain.then(() => this.performApplySettings());
    this.settingsChain = next.catch(() => {});
    return next;
  }

  private async performApplySettings(): Promise<void> {
    const settings = this.plugin.store.settings;
    const desired = {
      enabled: settings.agentServerEnabled,
      port: settings.agentServerPort,
      token: settings.agentServerToken,
    };
    const unchanged =
      this.running !== null &&
      this.running.enabled === desired.enabled &&
      this.running.port === desired.port &&
      this.running.token === desired.token;

    if (unchanged) return;
    await this.stop();

    if (!desired.enabled) return;

    const server = createHttpServer((request, response) => {
      void this.handle(request, response);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(desired.port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      this.server = server;
      this.running = desired;
      new Notice(tf("Agent API 已启动：http://127.0.0.1:{port}", { port: desired.port }));
    } catch (error) {
      logError(this.plugin.store, "Agent API 启动失败", error);
      new Notice(tf("Agent API 启动失败（端口 {port}）：{error}", { port: desired.port, error: String(error) }));
      this.running = null;
      this.server = null;
    }
  }

  async stop(): Promise<void> {
    // 先摘掉引用，避免并发 applySettings 再次 close 同一句柄。
    const server = this.server;
    this.server = null;
    this.running = null;
    if (!server) return;
    // keep-alive 长连接会让 close 回调一直不触发，reload 后端口残留。
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private json(response: NodeHttpResponse, status: number, payload: unknown): void {
    this.raw(response, status, JSON.stringify(payload));
  }

  /** 直接回放已序列化的响应体（幂等命中时复用首次结果，不重新落盘）。 */
  private raw(response: NodeHttpResponse, status: number, body: string): void {
    // 仅本机回环使用，不开放跨域，避免网页脚本借令牌读写知识库。
    // no-store：含笔记正文的响应不被本地代理/磁盘缓存（3.1）。
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(body);
  }

  /** Host 必须是 127.0.0.1:<port>（或 localhost），Origin 缺失或回环来源（3.1）。 */
  private isLoopbackRequest(request: NodeHttpRequest): boolean {
    const host = String(request.headers.host ?? "");
    const port = this.running?.port;
    const hostOk =
      host === `127.0.0.1:${port}` ||
      host === `localhost:${port}` ||
      host === "127.0.0.1" ||
      host === "localhost";
    if (!hostOk) return false;
    const origin = request.headers.origin;
    if (origin === undefined) return true;
    const o = String(origin);
    return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);
  }

  private async readBody(request: NodeHttpRequest): Promise<Record<string, unknown>> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let oversized = false;
    // 注意：不能在 for await 内直接 throw——异步迭代器 return() 会销毁请求流，
    // 413 响应将随连接一起被重置。超限后停止缓冲但继续排空上传，再抛错。
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        oversized = true;
        chunks.length = 0;
        continue;
      }
      if (!oversized) chunks.push(chunk);
    }
    if (oversized) throw new ApiError("PAYLOAD_TOO_LARGE", t("请求体过大（上限 1MB）"), 413);
    if (chunks.length === 0) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeUtf8(concatBytes(chunks)));
    } catch {
      throw new ApiError("INVALID_JSON", "请求体必须是合法的 JSON 对象", 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError("INVALID_JSON", "请求体必须是 JSON 对象", 400);
    }
    return parsed as Record<string, unknown>;
  }

  private async handle(request: NodeHttpRequest, response: NodeHttpResponse): Promise<void> {
    // 写请求的审计行先入队（confirm 挂起要绑定该记录），若最终响应是错误则撤回。
    let failedCall: ReturnType<AgentApi["logToolCall"]> | null = null;
    let releaseTaskLock: (() => void) | undefined;
    let taskReceipt = false;
    let statusCode = 200;
    /** 本次请求的幂等 scope；为空表示不参与幂等（读请求或未带幂等键）。 */
    let idempotencyScope = "";
    const rawResponse = response;
    let responseHeaders: Record<string, string> = {};
    response = {
      writeHead: (status, headers) => { statusCode = status; responseHeaders = headers; },
      end: (body) => {
        void (async () => {
          if (failedCall && statusCode >= 400) this.plugin.store.dropToolCall(failedCall);
          const scope = idempotencyScope;
          try {
            if (scope) {
              await this.plugin.store.finishRequestReceipt?.(scope, statusCode, body ?? "", this.idempotency.nowMs + (taskReceipt ? Math.max(this.idempotency.retentionMs, 24 * 60 * 60 * 1000) : this.idempotency.retentionMs));
            } else if (failedCall && statusCode >= 200 && statusCode < 300) {
              await this.plugin.store.saveCritical?.();
            }
          } catch {
            statusCode = 503;
            body = JSON.stringify({ code: "AUDIT_UNAVAILABLE", error: "Write status could not be persisted; inspect target before retrying" });
          } finally {
            if (scope) {
              const ok = statusCode >= 200 && statusCode < 300;
              this.activeReceipts.delete(scope);
              this.idempotency.settle(scope, ok ? { status: statusCode, body: body ?? "" } : null);
              idempotencyScope = "";
            }
          }
          rawResponse.writeHead(statusCode, responseHeaders);
          rawResponse.end(body);
        })().catch(error => logError(this.plugin.store, "Audit response failed", error));
      },
    };
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      this.json(response, 400, { error: t("非法的请求 URL"), code: "INVALID_URL" });
      return;
    }
    // 鉴权失败限速：在锁定窗口内拒绝所有请求。
    if (Date.now() < this.authFailLockUntil) {
      this.json(response, 429, { error: "too many attempts", code: "RATE_LIMITED" });
      return;
    }
    // Host/Origin 校验：仅接受回环来源，挡住 DNS rebinding 与跨站脚本的探测（3.1）。
    if (!this.isLoopbackRequest(request)) {
      this.json(response, 403, { error: "forbidden host" });
      return;
    }
    // 令牌只走 Authorization 头：?token= 查询串会落入日志/代理缓存，已移除支持。
    const supplied = String(request.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const expected = this.plugin.store.settings.agentServerToken;
    if (!expected || !tokensMatch(supplied, expected)) {
      this.authFailCount += 1;
      if (this.authFailCount >= this.AUTH_FAIL_MAX) {
        this.authFailLockUntil = Date.now() + this.AUTH_FAIL_LOCK_MS;
        this.authFailCount = 0;
        this.plugin.store.logDiagnostic(
          "security",
          "本地 API 鉴权失败次数过多，已临时锁定",
          `lockUntilMs=${this.authFailLockUntil} path=${redactAuditPath(url.pathname)}`
        );
      } else {
        this.plugin.store.logDiagnostic(
          "security",
          "本地 API 鉴权失败",
          `path=${redactAuditPath(url.pathname)}`
        );
      }
      // 排空 POST 请求体，避免 keep-alive 下未读数据堆积（3.2）。
      if (request.method === "POST") request.resume?.();
      this.json(response, 401, { error: "unauthorized" });
      return;
    }

    try {
      const api = this.plugin.agentApi;
      const query = url.searchParams;
      if (!routeEnabled(this.plugin.store.settings, url.pathname, query.get("scope"))) {
        request.resume?.();
        this.json(response, 403, { code: "MODULE_DISABLED", error: "Module disabled in Sediment" });
        return;
      }
      const body = request.method === "POST" ? await this.readBody(request) : {};
      const str = (value: string | null, fallback = ""): string => value ?? fallback;
      const num = (value: string | null, fallback: number): number => {
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
      };
      // 行号非法直接 400，不能让 NaN 流到 process() 触发 500。
      const taskLine = (value: unknown): number => {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new ApiError("INVALID_LINE", "行号必须为正整数", 400);
        }
        return parsed;
      };
      const agent =
        (str(query.get("agent"), "") || String(request.headers["x-agent"] ?? "")).slice(0, 200);
      // revert 请求体只有 snapshotId，用它作审计路径占位，避免审计行 path 为空（3.4）。
      const loggedPath = (
        (typeof body.path === "string" ? body.path : "") ||
        str(query.get("path"), "") ||
        (typeof body.snapshotId === "string" ? `snapshot:${body.snapshotId}` : "")
      ).slice(0, 1024);
      const tool = `${request.method} ${url.pathname}`;
      const isWrite = request.method !== "GET" && request.method !== "HEAD";

      // 写入幂等：同 key + 同方法 + 同路径 + 同 actor 在窗口内复用首次结果。
      // 必须在 logToolCall 之前判定，否则重放会多出一条审计行。
      let taskGuard: ReturnType<typeof parseTaskGuard> | undefined;
      if (body.taskBinding !== undefined) {
        if (!["/note", "/patch-note", "/frontmatter", "/memo", "/knowledge", "/worklog", "/tasks/complete", "/tasks/delegate", "/tasks/snapshot"].includes(url.pathname)) throw new ApiError("INVALID_INPUT", "Unsupported task binding", 400);
        if (!routeEnabled(this.plugin.store.settings, "/agent-task/status")) throw new ApiError("MODULE_DISABLED", "Agent task module disabled", 403);
        taskGuard = parseTaskGuard(body.taskBinding);
        checkTaskGuard(api, taskGuard);
        taskReceipt = true;
      }
      const clientKey = isWrite ? (taskGuard?.commandId ?? readIdempotencyKey(request, body)) : "";
      const receiptActor = taskGuard ? `task:${taskGuard.taskId}:${taskGuard.runId}` : agent;
      if (clientKey) {
        const scope = idempotencyKey(tool, receiptActor, { key: clientKey });
        const payload = { ...body };
        delete payload.idempotencyKey;
        const fingerprint = idempotencyKey(tool, receiptActor, { payload, query: url.search });
        let claimed = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const receipt = this.plugin.store.getRequestReceipt?.(scope, this.idempotency.nowMs);
          const active = this.activeReceipts.get(scope);
          if ((receipt && receipt.fingerprint !== fingerprint) || (active && active !== fingerprint)) {
            this.json(response, 409, { code: "IDEMPOTENCY_CONFLICT", error: "Idempotency key was used with different request data" });
            return;
          }
          if (receipt?.state === "completed" && !active) {
            if (receipt.path && !api.isReadablePath(receipt.path)) { this.json(response, 403, { code: "FORBIDDEN" }); return; }
            if (url.pathname.startsWith("/agent-task/")) assertTaskReceiptReadable(api, str(body.id as string), receipt.body ?? "{}");
            this.raw(response, receipt.status ?? 200, receipt.body ?? "");
            return;
          }
          if (receipt && !active) {
            this.json(response, 409, { code: "REQUEST_UNCERTAIN", error: "Previous request was interrupted; inspect target before a new request" });
            return;
          }
          const existing = this.idempotency.claim(scope);
          if (!existing) { claimed = true; break; }
          const first = await existing;
          if (first) {
            if (url.pathname.startsWith("/agent-task/")) assertTaskReceiptReadable(api, str(body.id as string), first.body);
            this.raw(response, first.status, first.body); return;
          }
        }
        if (!claimed) { this.json(response, 409, { code: "REQUEST_IN_FLIGHT" }); return; }
        idempotencyScope = scope;
        this.activeReceipts.set(scope, fingerprint);
        try {
          await this.plugin.store.beginRequestReceipt?.({ scope, fingerprint, state: "applying", path: typeof body.path === "string" ? body.path : undefined, expiresAt: this.idempotency.nowMs + this.idempotency.retentionMs }, this.idempotency.nowMs);
        } catch { throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist request; write cancelled", 503); }
      }

      if (isWrite && !clientKey) {
        const scope = idempotencyKey(tool, agent, { nonce: Array.from(crypto.getRandomValues(new Uint8Array(16))) });
        idempotencyScope = scope;
        try { await this.plugin.store.beginRequestReceipt?.({ scope, fingerprint: scope, state: "applying", path: typeof body.path === "string" ? body.path : undefined, expiresAt: this.idempotency.nowMs + this.idempotency.retentionMs }, this.idempotency.nowMs); }
        catch { throw new ApiError("AUDIT_UNAVAILABLE", "Cannot persist request; write cancelled", 503); }
      }

      const call = isWrite ? api.logToolCall(tool, agent, redactAuditPath(loggedPath)) : null;
      failedCall = call;
      // 每次请求独立的写上下文，杜绝并发请求串 agent / pendingId。
      const writeMeta = api.callMeta(tool, agent, call);
      if (taskGuard) {
        const guard = taskGuard;
        releaseTaskLock = acquireTaskLock(api, guard.taskId);
        checkTaskGuard(api, guard);
        writeMeta.taskGuard = guard;
        writeMeta.checkBase = () => checkTaskGuard(api, guard);
      }
      writeMeta.taskRaw = body;
      if (body.changeSetId !== undefined) {
        if (typeof body.changeSetId !== "string" || !/^[\w.-]{1,64}$/.test(body.changeSetId)
          || !["/note", "/patch-note", "/memo", "/knowledge", "/worklog"].includes(url.pathname)) {
          throw new ApiError("INVALID_INPUT", "Invalid or unsupported changeSetId", 400);
        }
        writeMeta.changeSetId = body.changeSetId;
        writeMeta.hold = true;
      }
      if (typeof body.rationale === "string") writeMeta.rationale = body.rationale.trim().slice(0, 500);

      switch (`${request.method} ${url.pathname}`) {
        case "GET /health":
          this.json(response, 200, { ok: true, plugin: "sediment", version: this.plugin.manifest.version, agentApiVersion: AGENT_API_VERSION, modules: features(this.plugin.store.settings) });
          return;
        case "GET /notes":
          this.json(response, 200, api.listNotes(str(query.get("folder")), num(query.get("limit"), 50)));
          return;
        case "GET /search":
          this.json(response, 200, await api.searchNotes(str(query.get("q")), num(query.get("limit"), 10)));
          return;
        case "GET /semantic-search":
          this.json(response, 200, await api.semanticSearch(str(query.get("q")), num(query.get("limit"), 10)));
          return;
        case "GET /note":
          this.json(response, 200, await api.readNote(str(query.get("path"))));
          return;
        case "POST /note": {
          const rawMode = str(body.mode as string, "create");
          if (rawMode !== "create" && rawMode !== "overwrite" && rawMode !== "append") {
            this.json(response, 400, { error: "mode 必须是 create、overwrite 或 append", code: "INVALID_MODE" });
            return;
          }
          const mode = rawMode;
          this.json(response, 200, await api.writeNote(str(body.path as string), str(body.content as string), mode, false, writeMeta));
          return;
        }
        case "POST /memo": {
          const tags = Array.isArray(body.tags) ? (body.tags as unknown[]).map(String) : [];
          this.json(
            response,
            200,
            await api.addMemo(
              str(body.text as string),
              tags,
              str(body.sourcePath as string) || undefined,
              typeof body.sourceLine === "number" ? body.sourceLine : undefined,
              false,
              writeMeta
            )
          );
          return;
        }
        case "GET /stats":
          this.json(response, 200, api.getStats(num(query.get("days"), 30)));
          return;
        case "GET /today":
          this.json(response, 200, api.getToday());
          return;
        case "GET /memos":
          this.json(response, 200, api.getMemos(num(query.get("limit"), 20)));
          return;
        case "GET /backlog":
          this.json(response, 200, api.getBacklog());
          return;
        case "GET /review":
          this.json(response, 200, api.generateWeeklyReview(str(query.get("date")) || undefined));
          return;
        case "POST /worklog": {
          const tags = Array.isArray(body.tags) ? (body.tags as unknown[]).map(String) : [];
          const files = Array.isArray(body.files) ? (body.files as unknown[]).map(String) : [];
          this.json(
            response,
            200,
            await api.recordWorkLog({
              agent: str(body.agent as string),
              task: str(body.task as string),
              summary: str(body.summary as string),
              decisions: str(body.decisions as string),
              learnings: str(body.learnings as string),
              openQuestions: str(body.openQuestions as string),
              files,
              tags,
            }, false, writeMeta)
          );
          return;
        }
        case "POST /knowledge": {
          if (typeof body.title !== "string" || !body.title.trim() || typeof body.content !== "string") {
            throw new ApiError("INVALID_INPUT", "Knowledge title and content must be strings, with a non-empty title", 400);
          }
          let templateOptions: ReturnType<typeof parseKnowledgeTemplateOptions>;
          try {
            templateOptions = parseKnowledgeTemplateOptions(body);
          } catch (error) {
            if (!(error instanceof KnowledgeTemplateError)) throw error;
            throw new ApiError("INVALID_INPUT", error.message, 400);
          }
          // Structured templates are strict: do not normalize malformed raw metadata into
          // plausible values before the core validates it. Preserve legacy coercion for
          // the default template and for callers that predate template support.
          if (templateOptions.template && templateOptions.template !== "default") {
            for (const field of ["category", "folder", "agent", "source"]) {
              if (body[field] !== undefined && typeof body[field] !== "string") {
                throw new ApiError("INVALID_INPUT", `Knowledge ${field} must be a string`, 400);
              }
            }
            for (const field of ["tags", "links"]) {
              const value = body[field];
              if (value !== undefined && (!Array.isArray(value) || !value.every(item => typeof item === "string"))) {
                throw new ApiError("INVALID_INPUT", `Knowledge ${field} must be an array of strings`, 400);
              }
            }
          }
          const tags = Array.isArray(body.tags) ? (body.tags as unknown[]).map(String) : [];
          const links = Array.isArray(body.links) ? (body.links as unknown[]).map(String) : [];
          this.json(
            response,
            200,
            await api.addKnowledge({
              title: body.title,
              content: body.content,
              category: str(body.category as string),
              folder: str(body.folder as string),
              agent: str(body.agent as string),
              source: str(body.source as string),
              tags,
              links,
              ...templateOptions,
            }, false, writeMeta)
          );
          return;
        }
        case "GET /context":
          this.json(response, 200, api.getDailyContext(num(query.get("days"), 7)));
          return;
        case "GET /worklogs":
          this.json(response, 200, api.listWorkLogs(num(query.get("days"), 7)));
          return;
        case "GET /categories":
          this.json(response, 200, api.getCategories());
          return;
        case "GET /active-context":
          this.json(response, 200, api.getActiveContext());
          return;
        case "GET /note-metadata":
          this.json(response, 200, await api.getNoteMetadata(str(query.get("path"))));
          return;
        case "GET /graph": {
          const types = str(query.get("types"), "outgoing,backlinks,tags")
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
          this.json(response, 200, api.getGraphNeighbors(str(query.get("path")), types));
          return;
        }
        case "GET /activity":
          this.json(response, 200, api.getToolActivity());
          return;
        case "GET /change-timeline":
          this.json(response, 200, api.getChangeTimeline(
            num(query.get("limit"), 50),
            str(query.get("agent"), "") || undefined,
            str(query.get("path"), "") || undefined
          ));
          return;
        case "GET /tasks":
          this.json(response, 200, await api.listTasks(str(query.get("scope"), "all")));
          return;
        case "POST /tasks/complete":
          this.json(response, 200, await api.completeTask(str(body.path as string), taskLine(body.line), false, writeMeta));
          return;
        case "POST /tasks/delegate":
          this.json(response, 200, await api.delegateTask(str(body.path as string), taskLine(body.line), false, writeMeta));
          return;
        case "POST /tasks/snapshot":
          this.json(response, 200, await api.snapshotTasks(false, writeMeta));
          return;
        case "POST /patch-note": {
          // 空串/未知值一律按「未指定」处理，不能把 "" 断言成合法枚举往下游传。
          const rawOperation = str(body.operation as string);
          const operation =
            rawOperation === "append_under_heading" ||
            rawOperation === "prepend_under_heading" ||
            rawOperation === "replace_block" ||
            rawOperation === "update_frontmatter"
              ? rawOperation
              : undefined;
          this.json(
            response,
            200,
            await api.patchNote({
              path: str(body.path as string),
              heading: str(body.heading as string) || undefined,
              find: str(body.find as string) || undefined,
              content: str(body.content as string),
              mode: str(body.mode as string, "replace") as "replace" | "append" | "prepend",
              operation,
              index: typeof body.index === "number" ? body.index : undefined,
              ifMatch: str(body.ifMatch as string) || undefined,
              expectedMtime: typeof body.expectedMtime === "number" ? body.expectedMtime : undefined,
              dryRun: body.dryRun === true,
            }, false, writeMeta)
          );
          return;
        }
        case "POST /frontmatter": {
          const updates = body.updates;
          if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
            this.json(response, 400, { error: "updates 必须是 JSON 对象", code: "INVALID_JSON" });
            return;
          }
          this.json(
            response,
            200,
            await api.updateFrontmatter(
              str(body.path as string),
              updates as Record<string, unknown>,
              str(body.ifMatch as string) || undefined,
              false,
              writeMeta
            )
          );
          return;
        }
        case "GET /agent-task/status":
          this.json(response, 200, taskStatus(api, str(query.get("id")) || undefined, query.has("runId") ? { runId: str(query.get("runId")), leaseToken: String(request.headers["x-task-lease"] ?? "") } : undefined));
          return;
        case "POST /agent-task/checkpoint":
          this.json(response, 200, await executeTaskAction(api, "checkpoint", str(body.id as string), undefined, false, writeMeta));
          return;
        case "POST /agent-task/claim":
          this.json(response, 200, await api.claimAgentTask(str(body.id as string), false, writeMeta));
          return;
        case "POST /agent-task/complete":
          this.json(
            response,
            200,
            await api.completeAgentTask(str(body.id as string), str(body.resultPath as string) || undefined, false, writeMeta)
          );
          return;
        case "GET /pomodoro":
          this.json(response, 200, api.getPomodoro());
          return;
        case "POST /pomodoro":
          this.json(response, 200, api.controlPomodoro(str(body.action as string, "toggle")));
          return;
        case "GET /agent/audit":
          this.json(response, 200, api.getAgentChanges(num(query.get("limit"), 20)));
          return;
        case "GET /pending":
          this.json(
            response,
            200,
            api.pendingStatus(str(query.get("id")) || undefined, num(query.get("limit"), 50))
          );
          return;
        case "POST /agent/revert":
          this.json(response, 200, await api.revertAgentChange(str(body.snapshotId as string), writeMeta));
          return;
        default:
          this.json(response, 404, { error: `未知接口：${request.method} ${url.pathname}` });
      }
    } catch (error) {
      if (error instanceof ApiError) {
        this.json(response, error.status, { error: error.message, code: error.code });
        return;
      }
      logError(this.plugin.store, "本地 API 请求处理失败", error instanceof Error ? error.message : String(error));
      this.json(response, 500, { error: sanitizeServerError(error), code: "INTERNAL" });
    } finally { releaseTaskLock?.(); }
  }
}

/** 已知可安全回显的业务错误前缀；其余 500 消息一律脱敏，避免泄露内部路径/堆栈。 */
const SAFE_ERROR_PREFIXES = [
  "笔记已存在：",
  "笔记不存在：",
  "版本冲突：",
  "找不到待办：",
  "速记不存在：",
  "访问被拒绝：",
  "frontmatter 未闭合",
];

/** 500 响应消息白名单：只透传已知业务错误文案，其余统一为通用提示。 */
export function sanitizeServerError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    SAFE_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix)) ||
    /^速记 \S+ 不是待办任务$/.test(message)
  ) {
    return message;
  }
  return t("内部错误，详情见插件诊断日志");
}
