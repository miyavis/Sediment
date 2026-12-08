import { requestUrl, TFile } from "obsidian";
import type { SedimentPlugin } from "../main";
import type { SedimentSettings } from "../types";
import { tf } from "../i18n";
import { isPathAllowedByMode, splitList } from "./access";
import { OllamaEmbeddingClient, cosineSimilarity, hashText, type RequestFn } from "./embedding";

export interface SemanticHit {
  path: string;
  score: number;
  snippet: string;
  matchType: "semantic";
  matchSource: "tf-idf" | "embedding";
}

/** 生产请求函数：Obsidian requestUrl（宿主代理，绕过 CORS），失败不抛、由客户端校验状态码。 */
const obsidianRequest: RequestFn = async (options) => {
  const response = await requestUrl({
    url: options.url,
    method: options.method,
    headers: options.headers,
    body: options.body,
    throw: false,
  });
  return { status: response.status, json: response.json };
};

const STOP_WORDS = new Set([
  "我们", "你们", "他们", "这个", "那个", "因为", "所以", "但是", "如果", "可以",
  "已经", "还是", "一个", "一些", "不是", "没有", "就是", "而且", "然后", "以及",
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "you",
  "your", "our", "has", "have", "had", "but", "not", "into", "about",
]);

const SYNONYM_GROUPS: string[][] = [
  ["配置", "设置", "设定", "config", "option", "setup"],
  ["报错", "错误", "异常", "失败", "error", "exception"],
  ["复盘", "总结", "回顾", "review", "retro"],
  ["知识库", "笔记库", "vault", "知识管理"],
  ["搜索", "检索", "查找", "search", "query"],
  ["沉淀", "积累", "归档", "deposit", "archive"],
  ["任务", "待办", "todo", "task"],
  ["专注", "番茄", "focus", "pomodoro"],
  ["文档", "说明", "手册", "doc", "documentation"],
  ["开发", "编程", "coding", "development"],
];

const SYNONYMS = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  for (const word of group) {
    const expanded = SYNONYMS.get(word) ?? [];
    for (const other of group) if (other !== word && !expanded.includes(other)) expanded.push(other);
    SYNONYMS.set(word, expanded);
  }
}

export function tokenizeSemanticText(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  // 与 tracker 的 \p{Script=Han} 计数口径一致：扩展区生僻字也必须进索引，否则检索漏召回。
  for (const run of lower.match(/\p{Script=Han}+/gu) ?? []) {
    // 按码点切分，避免把扩展区汉字的代理对从中间切开。
    const chars = [...run];
    if (chars.length === 1) tokens.push(chars[0]);
    for (let index = 0; index < chars.length - 1; index += 1) {
      tokens.push(chars[index] + chars[index + 1]);
    }
  }
  for (const word of lower.match(/[a-z0-9_]+/g) ?? []) {
    if (word.length > 1) tokens.push(word);
  }
  return tokens.filter((token) => !STOP_WORDS.has(token));
}

function expand(tokens: string[]): string[] {
  const expanded = new Set(tokens);
  for (const token of tokens) {
    for (const synonym of SYNONYMS.get(token) ?? []) expanded.add(synonym);
  }
  return [...expanded];
}

/**
 * 语义检索：默认纯本地的 TF-IDF 向量检索，带中文双字切分和轻量同义词扩展。
 * TF-IDF 默认不联网；可选 embedding 仅访问本机 Ollama 回环，不可用自动回退。
 * 索引常驻内存，vault 变化时可失效重建。
 */
export class SemanticIndex {
  private vectors = new Map<string, Map<string, number>>();
  /** 原始词频：单文件变更时用于增量调整 DF，避免全库重建。 */
  private tokenCounts = new Map<string, Map<string, number>>();
  private documentFrequency = new Map<string, number>();
  private documents = 0;
  private dirty = true;
  private buildPromise: Promise<void> | null = null;
  /** 增量更新串行队列：DF/documents 是全局共享状态，两个路径的更新重叠会互相踩。 */
  private updateQueue: Promise<void> = Promise.resolve();
  /** 失效代数：await 读盘期间若发生 invalidate()/全量重建，迟到的回填必须丢弃。 */
  private generation = 0;
  private embeddingVectors = new Map<string, number[]>();
  private embeddingCache = new Map<string, { hash: string; vector: number[] }>();
  private embeddingKey = "";
  private embeddingFailed = false;
  /** 索引失效节流：避免每次库变更都重置 embedding 失败状态、反复打 Ollama。 */
  private lastEmbeddingRetryAt = 0;

  constructor(private plugin: SedimentPlugin, private request: RequestFn = obsidianRequest) {}

  invalidate(): void {
    this.dirty = true;
    // 正在 await 读盘的增量更新不能再回填：索引已整体失效，下次搜索会全量重建。
    this.generation += 1;
    // 索引仍惰性重建（搜索时才做）；embedding 失败只允许每分钟重试一次。
    const now = Date.now();
    if (now - this.lastEmbeddingRetryAt > 60_000) {
      this.lastEmbeddingRetryAt = now;
      this.embeddingFailed = false;
    }
  }

  /**
   * 单文件变更的增量更新：只重算该文件向量并调整 DF。
   * TF-IDF 的 idf 会随 DF 轻微漂移，这里接受近似，避免每次库事件全量重读；
   * embedding 模式已有按 hash 的增量缓存，仍走全量失效那条路径。
   *
   * 「同步改索引 → 读文件 → 回填」整段串行执行：DF 与 documents 是全局计数，
   * 同路径（或跨路径）两次更新重叠会让同一份词频被累加两次。签名保持不变，
   * 调用方仍可 fire-and-forget。
   */
  invalidatePath(path: string): Promise<void> {
    const task = this.updateQueue
      .then(() => this.updatePath(path))
      .catch((error: unknown) => {
        // 队列链上不能留未处理的 rejection：一次异常不能卡死后续所有增量更新。
        console.error("Sediment: 语义索引增量更新异常", error);
      });
    this.updateQueue = task;
    return task;
  }

  private async updatePath(path: string): Promise<void> {
    // 全量重建进行中（buildPromise 未空）时 DF/documents 正被整体重写，
    // 这时做增量会互相写花：改为整体失效，让 build 的 do-while 再跑一轮。
    if (this.dirty || this.buildPromise !== null || this.plugin.store.settings.semanticEngine === "embedding") {
      this.invalidate();
      return;
    }
    const generation = this.generation;
    const had = this.tokenCounts.has(path);
    const previous = this.tokenCounts.get(path);
    if (previous) {
      for (const token of previous.keys()) {
        const count = (this.documentFrequency.get(token) ?? 0) - 1;
        if (count <= 0) this.documentFrequency.delete(token);
        else this.documentFrequency.set(token, count);
      }
    }
    this.tokenCounts.delete(path);
    this.vectors.delete(path);
    this.embeddingVectors.delete(path);

    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || !this.fileAllowed(file)) {
      if (had) this.documents = Math.max(0, this.documents - 1);
      return;
    }
    try {
      const text = await this.plugin.app.vault.cachedRead(file);
      // 读盘期间索引已失效/重建：旧计数已被重建覆盖，迟到的回填只会把 DF 写花。
      if (generation !== this.generation) return;
      const counts = new Map<string, number>();
      for (const token of tokenizeSemanticText(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
      this.tokenCounts.set(path, counts);
      for (const token of counts.keys()) {
        this.documentFrequency.set(token, (this.documentFrequency.get(token) ?? 0) + 1);
      }
      if (!had) this.documents += 1;
      const total = [...counts.values()].reduce((sum, count) => sum + count, 0) || 1;
      const vector = new Map<string, number>();
      for (const [token, count] of counts) {
        const idf = Math.log(1 + this.documents / (1 + (this.documentFrequency.get(token) ?? 0)));
        vector.set(token, (count / total) * idf);
      }
      this.vectors.set(path, vector);
    } catch {
      // 读盘期间索引已失效/重建：计数已由重建重写，这里再回退只会把 documents 减花。
      if (generation !== this.generation) return;
      // 旧 token/DF 已删除；读失败也必须回退文档数，否则分母计入幽灵文档，
      // IDF 会持续偏差到下次全量重建。
      if (had) this.documents = Math.max(0, this.documents - 1);
      this.plugin.store.logDiagnostic(
        "performance",
        tf("语义索引增量更新失败，已跳过：{path}", { path })
      );
    }
  }

  private deniedTags(): string[] {
    return splitList(this.plugin.store.settings.deniedTags);
  }

  /** 索引准入：黑名单目录 + 禁止标签，与 buildOnce 同口径。 */
  private fileAllowed(file: TFile): boolean {
    if (!this.isReachable(file.path)) return false;
    const denied = this.deniedTags();
    if (denied.length === 0) return true;
    const cache = this.plugin.app.metadataCache.getFileCache(file);
    const tags = [...(cache?.tags ?? []).map((tag) => tag.tag.replace(/^#/, ""))];
    const frontmatter = (cache?.frontmatter ?? {}) as Record<string, unknown>;
    const frontmatterTags = frontmatter.tags;
    if (Array.isArray(frontmatterTags)) tags.push(...frontmatterTags.map(String));
    return !tags.some((tag) => denied.includes(tag.replace(/^#/, "")));
  }

  /** 语义索引必须与 Agent 访问策略同口径：黑名单目录 + 白名单模式统一走 access.ts。 */
  private isReachable(path: string): boolean {
    return isPathAllowedByMode(path, this.plugin.store.settings);
  }

  /** 查询期门禁：索引可能在建好后才收紧标签/目录，逐条按当前设置复核。 */
  private pathAllowed(path: string): boolean {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile && this.fileAllowed(file);
  }

  private async buildOnce(): Promise<void> {
    const vault = this.plugin.app.vault;
    const files = vault.getMarkdownFiles().filter((file) => this.fileAllowed(file));
    // 全量重建会清空并重写 DF/documents：此时仍在 await 读盘的增量回填必须作废。
    this.generation += 1;

    this.vectors.clear();
    this.tokenCounts.clear();
    this.documentFrequency.clear();
    const rawCounts = new Map<string, Map<string, number>>();
    let unreadable = 0;
    let lastError = "";
    for (const file of files) {
      let text: string;
      try {
        text = await vault.cachedRead(file);
      } catch (error) {
        // 单个文件读失败不能拖垮整库索引：跳过并留诊断，其余笔记照常可用。
        unreadable += 1;
        lastError = error instanceof Error ? error.message : String(error);
        continue;
      }
      const tokens = tokenizeSemanticText(text);
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      rawCounts.set(file.path, counts);
      this.tokenCounts.set(file.path, counts);
      for (const token of counts.keys()) {
        this.documentFrequency.set(token, (this.documentFrequency.get(token) ?? 0) + 1);
      }
    }
    // DF/IDF 只按成功索引的笔记计数，避免跳过文件后 idf 整体偏大。
    this.documents = rawCounts.size;
    if (unreadable > 0) {
      this.plugin.store.logDiagnostic(
        "storage",
        tf("语义索引跳过 {count} 个读取失败的笔记：{error}", { count: unreadable, error: lastError }),
        undefined,
        false
      );
    }
    for (const [path, counts] of rawCounts) {
      const total = [...counts.values()].reduce((sum, count) => sum + count, 0) || 1;
      const vector = new Map<string, number>();
      for (const [token, count] of counts) {
        const idf = Math.log(1 + this.documents / (1 + (this.documentFrequency.get(token) ?? 0)));
        vector.set(token, (count / total) * idf);
      }
      this.vectors.set(path, vector);
    }

    if (this.plugin.store.settings.semanticEngine === "embedding") {
      try {
        await this.buildEmbeddings(files);
        this.embeddingFailed = false;
      } catch (error) {
        this.embeddingFailed = true;
        this.embeddingVectors.clear();
        this.plugin.store.logDiagnostic(
          "performance",
          tf("Embedding 不可用，已回退 TF-IDF：{error}", {
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    } else {
      this.embeddingVectors.clear();
    }
  }

  /** 向量化：按 hash 增量缓存，只 embed 新增/变化文件；模型或地址变更时整体重建。 */
  private async buildEmbeddings(files: import("obsidian").TFile[]): Promise<void> {
    const settings = this.plugin.store.settings;
    const key = `${settings.embeddingEndpoint}|${settings.embeddingModel}`;
    if (key !== this.embeddingKey) {
      this.embeddingCache.clear();
      this.embeddingVectors.clear();
      this.embeddingKey = key;
    }
    const client = new OllamaEmbeddingClient(settings.embeddingEndpoint, settings.embeddingModel, this.request);
    const texts: string[] = [];
    const targets: Array<{ path: string; hash: string }> = [];
    const alive = new Set(files.map((file) => file.path));
    // 向量与缓存都按 alive 清理：失败清空只会清 embeddingVectors，缓存项需同步淘汰。
    const known = new Set([...this.embeddingVectors.keys(), ...this.embeddingCache.keys()]);
    for (const path of known) {
      if (!alive.has(path)) {
        this.embeddingVectors.delete(path);
        this.embeddingCache.delete(path);
      }
    }
    for (const file of files) {
      let text: string;
      try {
        text = (await this.plugin.app.vault.cachedRead(file)).slice(0, 2000);
      } catch {
        // 扫描期间被删/移的文件只跳过自身：清掉旧向量，避免继续命中已失效内容。
        this.embeddingVectors.delete(file.path);
        this.embeddingCache.delete(file.path);
        continue;
      }
      const hash = hashText(text);
      const cached = this.embeddingCache.get(file.path);
      if (cached && cached.hash === hash) {
        this.embeddingVectors.set(file.path, cached.vector);
        continue;
      }
      texts.push(text);
      targets.push({ path: file.path, hash });
    }
    const BATCH = 16;
    for (let start = 0; start < texts.length; start += BATCH) {
      const vectors = await client.embed(texts.slice(start, start + BATCH));
      for (let offset = 0; offset < vectors.length; offset += 1) {
        const target = targets[start + offset];
        this.embeddingCache.set(target.path, { hash: target.hash, vector: vectors[offset] });
        this.embeddingVectors.set(target.path, vectors[offset]);
      }
    }
  }

  private async build(): Promise<void> {
    if (!this.dirty) return;
    if (this.buildPromise) return this.buildPromise;
    this.buildPromise = (async () => {
      do {
        this.dirty = false;
        await this.buildOnce();
      } while (this.dirty);
    })().finally(() => {
      this.buildPromise = null;
    });
    return this.buildPromise;
  }

  private vectorFor(tokens: string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const token of expand(tokens)) counts.set(token, (counts.get(token) ?? 0) + 1);
    const vector = new Map<string, number>();
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0) || 1;
    for (const [token, count] of counts) {
      const idf = Math.log(1 + this.documents / (1 + (this.documentFrequency.get(token) ?? 0)));
      vector.set(token, (count / total) * idf);
    }
    return vector;
  }

  private cosine(a: Map<string, number>, b: Map<string, number>): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (const value of a.values()) normA += value * value;
    for (const [key, value] of b) {
      normB += value * value;
      dot += (a.get(key) ?? 0) * value;
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  async search(query: string, limit = 10): Promise<SemanticHit[]> {
    const started = performance.now();
    if (!String(query ?? "").trim()) return [];
    await this.build();
    const cap = Math.max(1, Math.min(limit, 50));
    const settings = this.plugin.store.settings;
    let ranked: SemanticHit[] = [];
    if (settings.semanticEngine === "embedding" && !this.embeddingFailed && this.embeddingVectors.size > 0) {
      ranked = await this.searchByEmbedding(query, cap, settings);
    }
    if (ranked.length === 0) ranked = await this.searchByTfIdf(query, cap);
    const elapsed = performance.now() - started;
    if (elapsed > 80) {
      this.plugin.store.logDiagnostic(
        "performance",
        `语义检索耗时 ${elapsed.toFixed(0)}ms`,
        `notes=${this.vectors.size} results=${ranked.length}`
      );
    }
    return ranked;
  }

  private async searchByEmbedding(query: string, cap: number, settings: SedimentSettings): Promise<SemanticHit[]> {
    try {
      const client = new OllamaEmbeddingClient(settings.embeddingEndpoint, settings.embeddingModel, this.request);
      const [queryVector] = await client.embed([query.slice(0, 2000)]);
      const scored: Array<{ path: string; score: number }> = [];
      for (const [path, vector] of this.embeddingVectors) {
        if (!this.pathAllowed(path)) continue;
        const score = cosineSimilarity(vector, queryVector);
        if (score <= 0) continue;
        scored.push({ path, score });
      }
      scored.sort((a, b) => b.score - a.score);
      // 先截断再取片段：只为最终命中的几条读正文，避免整库 cachedRead。
      const hits: SemanticHit[] = [];
      for (const { path, score } of scored.slice(0, cap)) {
        hits.push({
          path,
          score,
          snippet: await this.snippetFor(path, query),
          matchType: "semantic",
          matchSource: "embedding",
        });
      }
      return hits;
    } catch (error) {
      this.embeddingFailed = true;
      this.plugin.store.logDiagnostic(
        "performance",
        tf("Embedding 不可用，已回退 TF-IDF：{error}", {
          error: error instanceof Error ? error.message : String(error),
        })
      );
      return [];
    }
  }

  private async searchByTfIdf(query: string, cap: number): Promise<SemanticHit[]> {
    const queryVector = this.vectorFor(tokenizeSemanticText(query));
    if (queryVector.size === 0) return [];
    // 先算分再截断，最后只为命中的几条读正文；与 embedding 路径口径一致。
    const scored: Array<{ path: string; score: number }> = [];
    for (const [path, documentVector] of this.vectors) {
      // 索引可能在设置收紧前建成；逐条按当前门禁复核，宁可少不可漏。
      if (!this.pathAllowed(path)) continue;
      const score = this.cosine(documentVector, queryVector);
      if (score > 0) scored.push({ path, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const hits: SemanticHit[] = [];
    for (const { path, score } of scored.slice(0, cap)) {
      hits.push({
        path,
        score,
        snippet: await this.snippetFor(path, query),
        matchType: "semantic",
        matchSource: "tf-idf",
      });
    }
    return hits;
  }

  private async snippetFor(path: string, query: string): Promise<string> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!file || !("extension" in file)) return "";
    const text = await this.plugin.app.vault.cachedRead(file as import("obsidian").TFile);
    const needle = tokenizeSemanticText(query)[0] ?? "";
    const position = needle ? text.toLowerCase().indexOf(needle) : -1;
    const start = Math.max(0, position - 60);
    return text.slice(start, start + 220).replace(/\s+/g, " ").trim();
  }
}
