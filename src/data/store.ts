import { recoverAgentTasks } from "../agent/task-ledger";
import { Notice, TFile, type Plugin } from "obsidian";
import {
  computeContribution,
  createEmptyDay,
  DEFAULT_DATA,
  type DayRecord,
  type AgentRequestReceipt,
  type DiagnosticRecord,
  type FocusSessionRecord,
  type MemoRecord,
  type PendingWriteRecord,
  type SedimentData,
  type SedimentSettings,
  type SnapshotRecord,
  type ToolCallRecord,
  type WorkLogRecord,
  type WriteDecisionRecord,
} from "../types";
import { t, tf } from "../i18n";
import { reconcilePendingWrites, markStaleByPaths } from "../agent/reconcile";
import { recordAgentUsage } from "./agent-usage";
import {
  corruptFields,
  DIAGNOSTICS_CAP,
  isRecord,
  normalizeAgentUsage,
  normalizeDayRecords,
  sanitizeLoadedData,
  tokenOf,
  trimDiagnostics,
  withoutSecrets,
} from "./store-sanitize";
import { redactSecrets } from "../agent/security";
import { allocateReviewKey, migrateReviewKeys } from "../features/review-keys";
import { archiveFilePath, clampRetention, partitionByMonth, toJsonl } from "../features/audit-archive";
import { dateKey } from "../utils/dates";
import { contentHash } from "../utils/hash";
import { ensureFolder, normalizeFolder } from "../utils/vault";
import { realPath, listDirectory, readTextFile } from "../utils/node";
import { ordinaryFileInfo, ownedDataFile, ownedVaultPath, safeSnapshotName } from "../utils/filesystem-scope";
import { logError, logWarning } from "../utils/log-error";

/** 诊断日志保留上限：超出后按分类保留底线淘汰最旧记录。诊断弹窗按此上限提示「还有更多」。 */
export { DIAGNOSTICS_CAP };

/** 审批决定保留上限（审计权威记录，独立于可调的调用流水上限）；时间线头部与存储共用此常量。 */
export const DECISIONS_CAP = 500;

/** 插件生成的备份名（毫秒 + 随机后缀）；清理时只认这种格式，不碰用户自有 data-*.json。 */
const BACKUP_NAME = /^data-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}-[a-z0-9]{4}$/;

/** 弹窗窗口兼容：Obsidian 环境用 window 计时器；纯 Node 测试环境没有 window，退回全局计时器。 */
const timerHost = (typeof window === "undefined" ? { setTimeout, clearTimeout } : window) as unknown as Window;
const nodeSetTimeout = (fn: () => void, ms: number): number => timerHost.setTimeout(fn, ms);
const nodeClearTimeout = (id: number): void => timerHost.clearTimeout(id);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    nodeSetTimeout(resolve, ms);
  });
}


/** data.json 备份条目（供恢复 UI 使用）。 */
export interface DataBackupInfo {
  /** 备份文件名（不含目录），如 data-2026-11-20-0830.json */
  name: string;
  /** 备份写入时间（毫秒时间戳，取文件 mtime） */
  savedAt: number;
  /** 文件字节数 */
  size: number;
}

/** restoreDataBackup 的结果：区分「副本已保存 / 无当前数据可备份」。 */
export interface RestoreBackupResult {
  /** 恢复副本路径；未创建副本时为空串。 */
  recoveryPath: string;
  /** saved=副本已写入；none=全新安装无当前数据可备份。
   *  副本写入失败不会出现在结果里：此时恢复会在覆盖前中止并抛错。 */
  recovery: "saved" | "none";
}

/** 只用到 data.json 探测/改名所需的最小 adapter 面：测试桩与移动端适配器可能缺项，调用前逐个判空。 */
interface DataFileAdapter {
  exists?: (path: string) => Promise<boolean>;
  rename?: (from: string, to: string) => Promise<void>;
  getFullPath?: (path: string) => string;
}

/** 包装 Obsidian 的 loadData/saveData，提供按天读写与防抖保存。 */
export class Store {
  /**
   * 每个实例独立一份默认值。字段初始化直接写 `= DEFAULT_DATA` 会让「还没 load 的实例」
   * 与模块级默认对象共享同一批数组/对象：此时任何一次 logDiagnostic、设置改动都会写进
   * 全局默认（后续实例与单测都会读到被污染的默认值）。深拷贝一次即可彻底隔离。
   */
  data: SedimentData = structuredClone(DEFAULT_DATA);
  migrationWarning: string | null = null;
  /** 最近一次 load/restore 保留的恢复副本路径（阻塞写入时供 Notice 展示）。 */
  recoveryCopyPath: string | null = null;
  /** data.json 本身读不出来（解析失败 / 文件在但读回 null）：已改名保留坏文件并阻塞写入。 */
  dataCorrupted = false;
  /** 给人看的损坏原因；未损坏时为空串（设置页据此展示「重置为新库 / 从备份恢复」）。 */
  corruptionReason = "";
  private persistenceBlocked = false;
  private saveTimer: number | null = null;
  /** 保存与备份串行链：避免并发 save/backup/restore 互相覆盖。 */
  private archiveChain: Promise<void> = Promise.resolve();
  private saveChain: Promise<void> = Promise.resolve();
  private backupChain: Promise<number> = Promise.resolve(0);
  private lastBackupAt = 0;
  /** 保存失败 Notice 节流：持续失败时 60s 内同类只弹一次，避免刷屏。 */
  private lastSaveNoticeAt = 0;
  /** 恢复 data 备份期间暂停保存：避免 await 窗口内旧内存态被别的 tracker 写回。 */
  private restoring = false;

  constructor(private plugin: Plugin) {}

  /** 用当前令牌脱敏：令牌可能出现在 Agent 可控的诊断消息/工具路径里，禁止明文落盘。 */
  private redact(text: string): string {
    const token = this.data.settings?.agentServerToken;
    return token ? redactSecrets(text, [token]) : text;
  }

  /** 记录可在真实环境查看的诊断事件；默认同时安排一次保存。 */
  logDiagnostic(
    category: DiagnosticRecord["category"],
    message: string,
    detail?: string,
    schedule = true
  ): void {
    // 诊断开关是唯一闸门：关闭时既不写记录、也不占 DIAGNOSTICS_CAP 配额、更不触发保存。
    // logError 同样走这里，所以关闭后连错误类诊断也不会落库。
    if (!this.data.settings?.diagnosticsEnabled) return;
    this.data.diagnostics ??= [];
    this.data.diagnostics.unshift({
      time: new Date().toISOString(),
      category,
      message: this.redact(message),
      detail: detail === undefined ? undefined : this.redact(detail),
    });
    if (this.data.diagnostics.length > DIAGNOSTICS_CAP) {
      this.data.diagnostics = trimDiagnostics(this.data.diagnostics, DIAGNOSTICS_CAP);
    }
    if (schedule) this.scheduleSave(2000);
  }

  private async preserveRecoveryCopy(raw: unknown): Promise<string> {
    try {
      const adapter = this.plugin.app?.vault?.adapter;
      if (!adapter?.write) return "";
      const recoveryDir = `${this.plugin.app.vault.configDir}/plugins/sediment/recovery`;
      await ensureFolder(this.plugin.app.vault, recoveryDir);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const path = `${recoveryDir}/data-${stamp}.json`;
      const text = JSON.stringify(withoutSecrets(raw), null, 2);
      await adapter.write(path, redactSecrets(text, [tokenOf(raw, this.data.settings?.agentServerToken ?? "")]));
      return path;
    } catch (error) {
      logError(this, "恢复副本创建失败", error);
      return "";
    }
  }

  /**
   * data.json 在库内的路径：优先用 manifest.dir（Obsidian 官方给插件目录），否则按 vault.configDir 拼。
   * 两者都拿不到时返回空串——调用方必须把「定位不到 data.json」当作「文件存在」处理：
   * 宁可误判成损坏并阻塞写入，也不能把读不出来的库当成全新安装，让下一次保存用空库覆盖原始数据。
   */
  private dataFilePath(): string {
    const manifest = this.plugin.manifest as { dir?: string; id?: string } | undefined;
    if (manifest?.dir) return `${manifest.dir}/data.json`;
    const configDir = this.plugin.app?.vault?.configDir;
    if (!configDir) return "";
    return `${configDir}/plugins/${manifest?.id ?? "sediment"}/data.json`;
  }

  private dataFileAdapter(): DataFileAdapter | undefined {
    // 官方 adapter 结构上已满足这个最小面（成员全可选），不需要再断言一次。
    return this.plugin.app?.vault?.adapter;
  }

  /**
   * 磁盘上是否真的存在 data.json：优先官方 adapter.exists，其次用绝对路径探测。
   * 探测本身出错时按「存在」处理——宁可误判成损坏并阻塞写入，也不能把读不出来的库
   * 当成全新安装，让下一次 save 用空库覆盖磁盘上的原始数据。
   */
  private async dataFileExists(): Promise<boolean> {
    // 路径都定位不到：按「存在」保守处理（见 dataFilePath 的说明），不做任何磁盘探测。
    const target = this.dataFilePath();
    if (!target) return true;
    const adapter = this.dataFileAdapter();
    if (!adapter) return false;
    try {
      if (typeof adapter.exists === "function") return await adapter.exists(target);
      if (!adapter.getFullPath) return false;
      // Legacy native metadata fallback is restricted to this plugin's data.json.
      const vault = this.plugin.app.vault;
      if (target !== `${vault.configDir}/plugins/sediment/data.json`) return true;
      return Boolean(ordinaryFileInfo(ownedDataFile(vault)));
    } catch (error) {
      logError(this, "探测 data.json 是否存在失败", error);
      return true;
    }
  }

  /**
   * 把磁盘上的坏 data.json 改名为恢复副本（data.json.corrupt-<时间戳>）。
   * 只改名不重写：坏内容解析不出来，preserveRecoveryCopy 那条「解析后另存」的路走不通，
   * 改名才能原样保住字节。失败时原文件保持原样（写入已被阻塞，不会被覆盖）。
   */
  private async quarantineDataFile(): Promise<string> {
    const from = this.dataFilePath();
    // 定位不到路径就没有可改名的目标：原文件保持原样（写入已被阻塞，不会被覆盖）。
    if (!from) return "";
    const adapter = this.dataFileAdapter();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const to = `${from}.corrupt-${stamp}`;
    try {
      if (typeof adapter?.rename === "function") {
        await adapter.rename(from, to);
        return to;
      }
      // Without the official rename capability, leave corrupt bytes untouched
      // and continue blocking writes; do not rename an arbitrary native path.
    } catch (error) {
      logError(this, "坏 data.json 改名保留失败", error);
    }
    return "";
  }

  /**
   * data.json 本身读不出来时的保守保护：改名保留坏文件、阻塞一切写入、不初始化空库覆盖磁盘。
   * 为什么不能当全新安装：后续任何一次 save 都会把空库写回 data.json，原始数据就此丢失。
   */
  private async enterCorruptedState(reason: string): Promise<void> {
    this.persistenceBlocked = true;
    this.dataCorrupted = true;
    this.corruptionReason = reason;
    this.cancelSaveTimer();
    // 内存态给一份全新空库供只读展示：sanitizeLoadedData 会复制 settings，
    // 直接复用 DEFAULT_DATA 会让后续对 settings 的改动污染全局默认值。
    this.data = sanitizeLoadedData({});
    const quarantined = await this.quarantineDataFile();
    this.recoveryCopyPath = quarantined || null;
    const detail = quarantined
      ? tf("恢复副本：{path}", { path: quarantined })
      : t("坏 data.json 未能改名保留，原文件保持原样");
    this.logDiagnostic("storage", reason, detail, false);
    new Notice(`${reason}\n${detail}`);
  }

  async load(): Promise<void> {
    let raw: unknown;
    try {
      raw = (await this.plugin.loadData()) as unknown;
    } catch (error) {
      // 读都读不出来（JSON 解析失败等）：必须按损坏处理，否则下一步就是空库覆盖坏文件。
      const message = error instanceof Error ? error.message : String(error);
      await this.enterCorruptedState(
        tf("data.json 读取失败（{error}），已暂停写入以保护原始数据", { error: message })
      );
      return;
    }
    if (raw == null && (await this.dataFileExists())) {
      // loadData 回 null 但磁盘上文件还在：内容被清空/截断，同样不能当全新安装。
      await this.enterCorruptedState(t("data.json 存在但内容无法解析，已暂停写入以保护原始数据"));
      return;
    }
    const loaded = isRecord(raw) ? (raw as Partial<SedimentData>) : {};
    let recoveryPath = "";
    let migratedVersion = false;
    if (isRecord(raw)) {
      const version = loaded.version;
      const corrupt = corruptFields(loaded);
      if (version === undefined && corrupt.length === 0) {
        // 旧数据无版本号：形状符合 v1 时补齐 version 并写回，失败才阻塞。
        try {
          await this.plugin.saveData({ ...raw, version: 1 });
          loaded.version = 1;
          migratedVersion = true;
        } catch (error) {
          logError(this, "数据版本号写回失败", error, "migration");
          this.persistenceBlocked = true;
          this.migrationWarning = t("数据版本号迁移失败，已暂停写入以保护原始数据");
          recoveryPath = await this.preserveRecoveryCopy(raw);
        }
      } else if (typeof version !== "number" || version !== 1) {
        this.persistenceBlocked = true;
        this.migrationWarning = typeof version === "number"
          ? tf("不支持的数据版本 {version}，已暂停写入以保护原始数据", { version })
          : t("数据缺少有效版本号，已暂停写入以保护原始数据");
        recoveryPath = await this.preserveRecoveryCopy(raw);
      } else if (corrupt.length > 0) {
        // 结构性损坏与版本守卫走同一条保护路径：保留恢复副本并阻塞写入。
        this.persistenceBlocked = true;
        this.migrationWarning = tf("数据结构损坏（{fields}），已暂停写入以保护原始数据", {
          fields: corrupt.join(", "),
        });
        recoveryPath = await this.preserveRecoveryCopy(raw);
      }
    } else if (raw != null) {
      this.persistenceBlocked = true;
      this.migrationWarning = t("数据格式异常，已暂停写入以保护原始数据");
      recoveryPath = await this.preserveRecoveryCopy(raw);
    }
    this.recoveryCopyPath = recoveryPath || null;
    this.data = sanitizeLoadedData(loaded);
    // 单条坏记录会被过滤；按集合汇总一条诊断，避免证据静默蒸发。
    const dropped: string[] = [];
    for (const key of ["memos", "workLogs", "toolCalls", "snapshots", "pendingWrites", "writeDecisions", "focusSessions"] as const) {
      const rawItems = (loaded as Record<string, unknown>)[key];
      const kept = (this.data as unknown as Record<string, unknown[]>)[key];
      if (Array.isArray(rawItems) && Array.isArray(kept) && rawItems.length !== kept.length) {
        dropped.push(`${key}: ${rawItems.length - kept.length}`);
      }
    }
    if (dropped.length > 0) {
      this.logDiagnostic(
        "storage",
        t("加载时丢弃了格式异常的审计记录"),
        dropped.join(" · "),
        false
      );
    }
    // 聚合字段是后加的：缺失/形状异常，或字段为空但流水已有记录时，按现有流水重建。
    this.data.agentUsage = normalizeAgentUsage(loaded.agentUsage, this.data.toolCalls);

    // 旧版调用没有审查键：按存储顺序补写，撞键的旧调用拿 #n；重复执行无副作用。
    const rekeyed = migrateReviewKeys(this.data);
    if (rekeyed > 0) {
      this.logDiagnostic(
        "migration",
        tf("已为 {n} 条旧调用补写变更审查键，避免同毫秒调用共用结案状态", { n: rekeyed }),
        undefined,
        false
      );
    }

    if (migratedVersion) {
      this.logDiagnostic("migration", "已自动补齐数据版本号 v1", undefined, false);
    }
    if (this.migrationWarning) {
      this.logDiagnostic(
        "migration",
        this.migrationWarning,
        recoveryPath ? tf("恢复副本：{path}", { path: recoveryPath }) : t("恢复副本创建失败"),
        false
      );
    }

    // 编辑会话去重表只保留最近两天，避免无限增长。
    const keepSince = dateKey(new Date(Date.now() - 86400000));
    for (const key of Object.keys(this.data.editSessions)) {
      if (key < keepSince) delete this.data.editSessions[key];
    }
    this.data.days = normalizeDayRecords(this.data.days, this.data.settings);
  }

  /** 权重或封顶变更后，按当前设置全量重算历史贡献分。 */
  recomputeContributions(): void {
    for (const key of Object.keys(this.data.days)) {
      this.data.days[key].contribution = computeContribution(this.data.days[key], this.settings);
    }
    this.scheduleSave();
  }

  private cancelSaveTimer(): void {
    if (this.saveTimer !== null) {
      nodeClearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /** 只等待在途 IO 落地，不额外保存当前内存态（恢复前调用：旧数据反正要被替换）。 */
  private async waitForIdleIO(): Promise<void> {
    this.cancelSaveTimer();
    await this.archiveChain;
    await this.saveChain;
    await this.backupChain;
  }

  /** 卸载前冲刷：把当前内存态作为最后一次保存入队，再等待全部 IO 结束。 */
  async flush(): Promise<void> {
    this.cancelSaveTimer();
    await this.save();
    // 备份链可能在等待期间增长：循环直到稳定，避免卸载时漏掉最后一次备份（3.8）。
    let previous = this.backupChain;
    for (let i = 0; i < 5; i += 1) {
      await previous;
      if (this.backupChain === previous) break;
      previous = this.backupChain;
    }
    await previous;
  }

  /** Critical audit checkpoints must not acknowledge an unsuccessful write. */
  async saveCritical(): Promise<void> {
    this.cancelSaveTimer();
    const next = this.saveChain.then(async () => {
      await this.archiveChain;
      if (this.persistenceBlocked || this.restoring) throw new Error("Audit persistence unavailable");
      let error: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try { await this.plugin.saveData(this.data); return; }
        catch (failure) { error = failure; if (attempt < 2) await delay(120 * 2 ** attempt); }
      }
      throw error;
    });
    this.saveChain = next.catch(() => {});
    return next;
  }

  getRequestReceipt(scope: string, now: number): AgentRequestReceipt | undefined {
    this.data.requestReceipts ??= [];
    for (let i = this.data.requestReceipts.length - 1; i >= 0; i--) {
      const record = this.data.requestReceipts[i];
      if (record.state === "completed" && record.expiresAt <= now) this.data.requestReceipts.splice(i, 1);
    }
    return this.data.requestReceipts.find(r => r.scope === scope);
  }

  async beginRequestReceipt(receipt: AgentRequestReceipt, now: number): Promise<void> {
    this.getRequestReceipt(receipt.scope, now);
    const receipts = this.data.requestReceipts ??= [];
    if (receipts.length >= 500) throw new Error("Audit request journal full; wait for completed receipts to expire");
    receipts.push(receipt);
    try { await this.saveCritical(); } catch (error) { receipt.state = "failed"; throw error; }
  }

  async finishRequestReceipt(scope: string, status: number, body: string, expiresAt: number): Promise<void> {
    const receipts = this.data.requestReceipts ??= [];
    const receipt = receipts.find(r => r.scope === scope);
    if (!receipt) return;
    if (status >= 400 && status < 500) receipts.splice(receipts.indexOf(receipt), 1);
    else if (status >= 200 && status < 300) {
      receipt.state = "completed"; receipt.status = status; receipt.body = this.redact(body); receipt.expiresAt = expiresAt;
      try { const result = JSON.parse(body) as { path?: string; vaultPath?: string }; receipt.path ??= result?.path ?? result?.vaultPath; } catch { /* no path returned */ }
      if (receipt.body.length > 65536) { receipt.status = 409; receipt.body = JSON.stringify({ code: "RESULT_NOT_RETAINED", error: "Request completed; response too large to retain" }); }
    } else receipt.state = "failed";
    try { await this.saveCritical(); } catch (error) {
      if (!receipts.includes(receipt)) receipts.push(receipt);
      receipt.state = "failed"; delete receipt.status; delete receipt.body; throw error;
    }
  }

  /** Never replay a write left applying by an interrupted process. */
  async recoverInterruptedWrites(): Promise<void> {
    if (this.persistenceBlocked || this.restoring) return;
    let changed = recoverAgentTasks(this.data);
    for (const record of [...this.data.pendingWrites]) {
      if (record.transactionState !== "applying") continue;
      changed = true;
      const file = this.plugin.app.vault.getAbstractFileByPath(record.path);
      let currentHash: string | undefined;
      try { if (file instanceof TFile) currentHash = contentHash(await this.plugin.app.vault.read(file)); } catch { /* uncertain */ }
      const exact = ["write_note", "patch_note", "frontmatter"].includes(record.request.kind);
      const task = record.request.kind === "task_transition" ? this.data.agentTasks?.find(item => item.id === record.request.args.id) : undefined;
      const command = record.request.args.command as { commandId?: string; revision?: number } | undefined;
      const appliedTaskEvent = task && !task.applying ? task.events.find(event => event.pendingId === record.id
        && event.commandId === command?.commandId && event.action === record.request.args.action && event.revision === (command?.revision ?? -2) + 1) : undefined;
      const expectedAfter = exact ? record.expectedAfterHash : appliedTaskEvent?.projectionHash;
      if (expectedAfter && (appliedTaskEvent || expectedAfter !== record.beforeHash) && currentHash === expectedAfter) {
        this.removePendingWrite(record.id);
        this.releaseToolCall(record.id);
        let snapshotId: string | undefined;
        if (record.beforeHash) {
          try {
            const vault = this.plugin.app.vault;
            const dir = ownedVaultPath(vault, "backups");
            const relative = `${vault.configDir}/plugins/sediment/backups`;
            const names = typeof vault.adapter.list === "function"
              ? (await vault.adapter.list(relative)).files.filter(path => path.startsWith(relative + "/")).map(path => path.slice(relative.length + 1))
              : listDirectory(dir);
            const suffix = "-tx-" + contentHash(record.id).slice(0, 16) + ".md";
            for (const id of names) {
              if (!safeSnapshotName(id) || !id.endsWith(suffix)) continue;
              const file = ownedVaultPath(vault, "backups", id);
              if (!ordinaryFileInfo(file)) continue;
              const content = typeof vault.adapter.read === "function" ? await vault.adapter.read(`${relative}/${id}`) : readTextFile(file, "utf8");
              if (ownedVaultPath(vault, "backups", id) === file && ordinaryFileInfo(file) && contentHash(content) === record.beforeHash) {
                snapshotId = id;
                break;
              }
            }
          } catch { /* no verified snapshot */ }
          if (snapshotId && !this.data.snapshots.some(snapshot => snapshot.id === snapshotId)) this.addSnapshot({ id: snapshotId, path: record.path, time: record.time, agent: record.agent, tool: record.tool, empty: record.beforeHash === contentHash("") });
        }
        this.recordWriteDecision({ ...record, afterHash: currentHash, snapshotId }, "approved", "recovered_after_restart");
      } else {
        record.transactionState = "failed"; record.stale = true; record.failureReason = "Interrupted approval; inspect the current note before submitting a new proposal";
      }
    }
    for (const receipt of this.data.requestReceipts ?? []) {
      if (receipt.state === "applying") { receipt.state = "failed"; changed = true; }
    }
    if (changed) await this.saveCritical();
  }

  async save(): Promise<void> {
    if (this.persistenceBlocked || this.restoring) return;
    this.cancelSaveTimer();
    const next = this.saveChain.then(async () => {
      await this.archiveChain;
      await this.persistWithRetry();
    });
    // 保存失败不向调用方抛错（沿用旧语义），但失败链不能阻塞后续保存。
    this.saveChain = next.catch(() => {});
    return next;
  }

  /** 实际写盘：失败退避重试 3 次；成功后再触发一次自动备份。 */
  private async persistWithRetry(): Promise<void> {
    if (this.persistenceBlocked || this.restoring) return;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.plugin.saveData(this.data);
        // 绑定保存点快照：必须立即深拷贝，否则 backupChain 排队期间原地写入会污染备份。
        // 只有本次真的会触发备份时才克隆，避免每次 debounce 保存都深拷贝全量数据。
        const now = Date.now();
        const willBackup = this.data.settings.backupEnabled && now - this.lastBackupAt >= 3_600_000;
        const snapshotAtSave = willBackup
          ? JSON.parse(JSON.stringify(this.data)) as SedimentData
          : undefined;
        // 备份与保存串行：await 完成后再返回，避免下次保存在备份尚未落地时开始。
        const backupResult = await this.backupData(false, snapshotAtSave);
        if (backupResult === 0) {
          logWarning(this, "备份被跳过", "备份已在最近 1 小时内完成");
        } else {
          logError(this, "自动备份失败", backupResult);
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await delay(120 * 2 ** attempt);
      }
    }
    logError(this, "保存 data.json 失败", lastError);
    const now = Date.now();
    if (now - this.lastSaveNoticeAt >= 60_000) {
      this.lastSaveNoticeAt = now;
      new Notice(t("数据保存失败，请检查磁盘空间或文件权限"));
    }
  }

  /** 把 data.json 备份写入库内普通文件夹，按设置保留最近若干份。失败向调用方抛错。 */
  async backupData(force = false, snapshot?: SedimentData): Promise<number> {
    // 写入被阻塞（数据保护）时拒绝备份：此时内存态是空库，备份会写出空快照，
    // 更糟的是 performBackup 会按保留份数把磁盘上真正可用的旧备份清理掉。
    if (this.persistenceBlocked) {
      throw new Error(t("数据写入已暂停以保护原始数据，暂时无法备份"));
    }
    const data = snapshot ?? this.data;
    const next = this.backupChain.then(() => this.performBackup(force, data));
    this.backupChain = next.catch(() => 0);
    return next;
  }

  private async performBackup(force: boolean, data: SedimentData): Promise<number> {
    if (!this.data.settings.backupEnabled && !force) return 0;
    const now = Date.now();
    if (!force && now - this.lastBackupAt < 3_600_000) return 0;

    const folder = normalizeFolder(this.data.settings.backupFolder);
    // 禁止路径穿越：备份目录不能包含 ".."，避免写入 Vault 外。
    if (folder.split("/").some((part) => part === ".." || part === ".")) {
      throw new Error(t("备份目录不合法：不允许 . 或 .."));
    }
    await ensureFolder(this.plugin.app.vault, folder);
    const date = new Date();
    // 毫秒 + 随机后缀：并发/同分钟内多次备份不写同名文件，避免互相覆盖。
    const stamp = `${dateKey(date)}-${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}${String(date.getSeconds()).padStart(2, "0")}-${String(date.getMilliseconds()).padStart(3, "0")}-${Math.random().toString(36).slice(2, 6)}`;
    const path = folder ? `${folder}/data-${stamp}.json` : `data-${stamp}.json`;
    // 备份写在库内普通目录（可能随同步外发），移除令牌；恢复时回填当前令牌。
    // 再对整段文本兜底脱敏：Agent 可控字段里可能被塞入令牌。
    const text = JSON.stringify(withoutSecrets(data), null, 2);
    await this.plugin.app.vault.adapter.write(
      path,
      redactSecrets(text, [tokenOf(data, this.data.settings?.agentServerToken ?? "")])
    );
    this.lastBackupAt = now;

    // 备份目录为库根目录（或空串）时只备份不清理，避免误删用户自有的 data-*.json 文件。
    if (!folder) return 1;
    const keep = Math.max(1, this.data.settings.backupKeep);
    // 计数滞后说明：vault.getFiles() 读的是元数据缓存，可能尚未收录刚 adapter.write 的新快照，
    // 于是本轮 slice(keep) 少删一份，磁盘短暂保留 keep+1 份；下一次备份缓存追上后即收敛回 keep。
    // 这是「宁可多留一份、绝不误删」的有意取舍，不做激进的 keep-1 预扣（缓存若已收录反而会少留）。
    const backups = this.plugin.app.vault
      .getFiles()
      .filter((file) => file.extension === "json" && BACKUP_NAME.test(file.basename) &&
        file.path.startsWith(`${folder}/`) && !file.path.slice(folder.length + 1).includes("/"))
      .sort((a, b) => b.stat.mtime - a.stat.mtime);
    for (const old of backups.slice(keep)) await this.plugin.app.fileManager.trashFile(old);
    return 1;
  }

  /**
   * 列出备份目录中的 data.json 备份，按时间倒序（供恢复 UI 使用）。
   * 复用既有实现、不另起一套：`await store.listDataBackups()` 同样可用（await 数组即数组本身），
   * 条目上的 name 可直接喂给 restoreDataBackup，savedAt/size 供列表展示。
   */
  listDataBackups(): DataBackupInfo[] {
    const folder = normalizeFolder(this.data.settings.backupFolder);
    return this.plugin.app.vault
      .getFiles()
      .filter((file) => file.extension === "json" && BACKUP_NAME.test(file.basename) &&
        (folder
          ? file.path.startsWith(`${folder}/`) && !file.path.slice(folder.length + 1).includes("/")
          : !file.path.includes("/")))
      .map((file) => ({ name: file.name, savedAt: file.stat.mtime, size: file.stat.size }))
      .sort((a, b) => b.savedAt - a.savedAt);
  }

  /**
   * 从备份恢复 data.json：先把当前 data.json 存为恢复副本，再写回备份内容并重载内存态。
   * 返回 { recoveryPath, recovery }：recovery 区分副本已保存 / 无当前数据 / 副本写入失败，
   * 全新安装（无 data.json）不再被误报为「恢复副本创建失败」。
   * 文件名非法（含路径穿越）或备份损坏时抛错。
   */
  async restoreDataBackup(name: string): Promise<RestoreBackupResult> {
    // 恢复前先让在途保存/备份落地，否则旧数据可能覆盖刚恢复的备份。
    await this.waitForIdleIO();
    if (this.restoring) throw new Error(t("已有数据恢复正在进行"));
    this.restoring = true;
    try {
    if (!/^data-[A-Za-z0-9._-]+\.json$/.test(name) || name.includes("..")) {
      throw new Error(t("备份文件名不合法"));
    }
    const folder = normalizeFolder(this.data.settings.backupFolder);
    const path = folder ? `${folder}/${name}` : name;
    if (!this.plugin.app.vault.getAbstractFileByPath(path)) {
      throw new Error(tf("备份不存在或已被清理：{name}", { name }));
    }
    // 软链校验：确认备份文件的真实路径仍在备份目录内，防止通过软链读取库外文件。
    const adapter = this.plugin.app.vault.adapter as { getFullPath?: (path: string) => string };
    const backupAbs = adapter.getFullPath?.(folder ?? "");
    const targetAbs = adapter.getFullPath?.(path);
    if (backupAbs && targetAbs) {
      const resolved = realPath(targetAbs);
      const root = backupAbs.replace(/[\\/]+$/, "");
      if (resolved !== root && !resolved.startsWith(`${root}/`) && !resolved.startsWith(`${root}\\`)) {
        throw new Error(t("备份文件通过符号链接指向库外，禁止访问"));
      }
    }
    const content = await this.plugin.app.vault.adapter.read(path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error(tf("备份内容损坏，无法恢复：{name}", { name }));
    }
    const candidate = parsed as Partial<SedimentData>;
    if (!isRecord(parsed) || corruptFields(candidate).length > 0 ||
      (candidate.version != null && candidate.version !== 1)) {
      throw new Error(tf("备份内容损坏，无法恢复：{name}", { name }));
    }
    // 恢复前保留当前 data.json，恢复错了也能回退。
    // 当前数据存在但副本写不出去时中止恢复：没有回退保险就覆盖，等于不可逆地丢数据。
    // 当前 data.json 已损坏到读不出来时（保守保护期间）无法解析后另存，改用改名原样保留字节。
    let currentRaw: unknown = null;
    let readable = true;
    try {
      currentRaw = (await this.plugin.loadData()) as unknown;
    } catch (error) {
      readable = false;
      logError(this, "当前 data.json 读取失败，改为改名保留", error);
    }
    let recoveryPath = "";
    let recovery: RestoreBackupResult["recovery"] = "none";
    if (!readable) {
      recoveryPath = await this.quarantineDataFile();
      if (recoveryPath) {
        recovery = "saved";
      } else {
        // 改名也失败：用户已明确选择恢复，继续覆盖，但把「没有回退副本」记进诊断。
        logError(this, "坏 data.json 改名保留失败，恢复将继续覆盖当前文件", "quarantine failed");
      }
    } else if (currentRaw != null) {
      recoveryPath = await this.preserveRecoveryCopy(currentRaw);
      if (!recoveryPath) {
        throw new Error(t("恢复副本创建失败，已中止恢复：当前数据未被覆盖"));
      }
      recovery = "saved";
    }
    // 只恢复数据域：settings（权限、白名单、目录、端口、令牌）保留当前值，
    // 否则修统计会把旧权限/旧令牌一起回滚，令牌也会被备份里的空值覆盖成 401。
    // 快照索引与待审队列不从备份回写：备份里的旧索引会「复活」磁盘上已不存在的快照，
    // 旧待审项也会回到队列里变成点不动的死项。
    const currentSnapshots = this.data.snapshots ?? [];
    // 只删除已确认不存在的安全文件对应索引；异常路径的元数据仍供人工核查。
    const snapshots = currentSnapshots.filter(snapshot => {
      try { return Boolean(ordinaryFileInfo(ownedVaultPath(this.plugin.app.vault, "backups", snapshot.id))); }
      catch { return true; }
    });
    await this.plugin.saveData({
      ...candidate,
      version: 1,
      snapshots,
      pendingWrites: [],
      settings: { ...this.data.settings, agentServerToken: this.data.settings.agentServerToken },
    });
    this.persistenceBlocked = false;
    this.migrationWarning = null;
    this.dataCorrupted = false;
    this.corruptionReason = "";
    this.recoveryCopyPath = null;
    await this.load();
    new Notice(t("已恢复数据备份：待审队列已清空，快照索引保留当前值（磁盘上已不存在的快照已剔除）"));
    return { recoveryPath, recovery };
    } finally {
      this.restoring = false;
    }
  }

  /** 写入是否因数据保护被暂停（恢复 UI 可据此提示）。 */
  get isPersistenceBlocked(): boolean {
    return this.persistenceBlocked;
  }

  /**
   * 用户确认「重置为新库」后调用：写入一份空库并解除写入阻塞。
   * 之前改名的坏文件（data.json.corrupt-*）不会被删除或清理，recoveryCopyPath 继续指向它。
   * 设置项沿用当前内存态（令牌/权限/目录）：重置只清统计数据，不该顺手把用户锁在门外。
   */
  async resetToFreshData(): Promise<void> {
    await this.waitForIdleIO();
    if (this.restoring) throw new Error(t("已有数据恢复正在进行"));
    this.restoring = true;
    try {
      const fresh = sanitizeLoadedData({ version: 1, settings: { ...this.data.settings } });
      // 先落盘再解除阻塞：写失败时保持保护状态，磁盘上的坏文件/恢复副本原样不动。
      await this.plugin.saveData(fresh);
      this.data = fresh;
      this.cancelSaveTimer();
      this.persistenceBlocked = false;
      this.dataCorrupted = false;
      this.corruptionReason = "";
      this.migrationWarning = null;
      new Notice(t("已重置为新库；原始数据保留在恢复副本中"));
    } finally {
      this.restoring = false;
    }
  }

  scheduleSave(delay = 800): void {
    // 阻塞期间连定时器都不排：save 本身也会 no-op，这里只是避免空库反复排队空转。
    if (this.persistenceBlocked || this.restoring) return;
    if (this.saveTimer !== null) nodeClearTimeout(this.saveTimer);
    this.saveTimer = nodeSetTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, delay);
  }

  get settings(): SedimentSettings {
    return this.data.settings;
  }

  todayKey(): string {
    return dateKey(new Date());
  }

  getDay(key: string): DayRecord {
    return { ...createEmptyDay(), ...(this.data.days[key] ?? {}) };
  }

  ensureDay(key: string): DayRecord {
    let day = this.data.days[key];
    if (!day) {
      day = createEmptyDay();
      this.data.days[key] = day;
    }
    return day;
  }

  updateDay(key: string, mutate: (day: DayRecord) => void): DayRecord {
    const day = this.ensureDay(key);
    mutate(day);
    day.wordsAdded = Math.max(0, Math.round(day.wordsAdded));
    day.wordsRemoved = Math.max(0, Math.round(day.wordsRemoved));
    day.edits = Math.max(0, Math.round(day.edits));
    day.notesCreated = Math.max(0, Math.round(day.notesCreated));
    day.tasksCompleted = Math.max(0, Math.round(day.tasksCompleted));
    day.focusMinutes = Math.max(0, Math.round(day.focusMinutes));
    day.contribution = computeContribution(day, this.settings);
    this.scheduleSave();
    return day;
  }

  /** Serialize monthly writes, including adapters that implement append via read/write. */
  private prune<T extends { time?: string }>(
    rows: T[], cap: number, kind: "tool-calls" | "decisions" | "snapshots" | "memos"
  ): void {
    if (rows.length <= cap) return;
    const removed = rows.splice(cap);
    if (!this.settings.auditAutoArchive) return;
    const folder = normalizeFolder(this.settings.archiveFolder);
    this.archiveChain = this.archiveChain.then(async () => {
      for (const [month, batch] of partitionByMonth(removed)) {
        try { await this.archivePruned(archiveFilePath(folder, kind, month), batch, folder); }
        catch (error) {
          for (let i = 0; i < batch.length; i += 1000) {
            rows.splice(Math.min(cap + i, rows.length), 0, ...batch.slice(i, i + 1000));
          }
          logError(this, "归档失败，已保留记录", error);
        }
      }
    });
  }

  private async archivePruned(
    path: string,
    records: readonly unknown[],
    folder: string
  ): Promise<void> {
    const vault = this.plugin.app?.vault;
    const adapter = vault?.adapter as
      | {
          write?: (path: string, data: string) => Promise<void>;
          read?: (path: string) => Promise<string>;
          append?: (path: string, data: string) => Promise<void>;
        }
      | undefined;
    if (!vault || !adapter) throw new Error("Archive adapter unavailable");
    if (folder) await ensureFolder(vault, folder);
    const text = toJsonl(records);
    if (adapter.append) return adapter.append(path, text);
    if (!adapter.read || !adapter.write) throw new Error("Archive adapter cannot append");
    let previous = "";
    try { previous = await adapter.read(path); }
    catch (error) {
      // 仅在确认文件不存在时创建归档；显式的其他错误码不可被消息文本覆盖。
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== undefined ? code !== "ENOENT" : !/no such file/i.test(String(error))) throw error;
    }
    await adapter.write(path, previous + text);
  }

  addMemo(memo: MemoRecord): void {
    this.data.memos.unshift(memo);
    const cap = clampRetention(this.data.settings.retentionMemos, 2000);
    this.prune(this.data.memos, cap, "memos");
    this.scheduleSave();
  }

  addWorkLog(log: WorkLogRecord): void {
    this.data.workLogs.unshift(log);
    if (this.data.workLogs.length > 500) this.data.workLogs.length = 500;
    this.scheduleSave();
  }

  /** 记录一次调用；返回记录本身，供 confirm 档随后标记为挂起。
   *  countUsage=false 用于采纳补记，避免同一次请求在客户端调用统计里算两次。 */
  logToolCall(record: ToolCallRecord, countUsage = true): ToolCallRecord {
    if (record.path) record.path = this.redact(record.path);
    // agent / tool 同样来自请求侧，令牌可能被塞进这些字段，统一脱敏。
    if (record.agent) record.agent = this.redact(record.agent);
    if (record.tool) record.tool = this.redact(record.tool);
    // 审查键在录入时一次定死：同毫秒同路径的后续调用拿 #n，避免两条调用共用结案状态。
    if (!record.reviewKey) record.reviewKey = allocateReviewKey(record, this.data.toolCalls);
    this.data.toolCalls.unshift(record);
    const callCap = clampRetention(this.data.settings.retentionCalls, 500);
    this.prune(this.data.toolCalls, callCap, "tool-calls");
    if (countUsage) recordAgentUsage(this.data.agentUsage, record.agent, record.time, record.tool);
    this.scheduleSave(2000);
    return record;
  }

  /** 把当前请求的调用标记为挂起中：它还没落盘，不能进变更审查。 */
  markToolCallHeld(call: ToolCallRecord | null, pendingId: string): void {
    if (!call) return;
    call.held = true;
    call.pendingId = pendingId;
    this.scheduleSave(2000);
  }

  /** 采纳后让原调用进入变更审查（去掉 held）；返回是否命中挂起记录。 */
  releaseToolCall(pendingId: string): boolean {
    const call = this.data.toolCalls.find((item) => item.pendingId === pendingId && item.held);
    if (!call) return false;
    delete call.held;
    this.scheduleSave(2000);
    return true;
  }

  /** 移除一次写请求的调用流水（鉴权/参数/路由失败时不留审计行）。按引用匹配。 */
  dropToolCall(call: ToolCallRecord): void {
    const index = this.data.toolCalls.indexOf(call);
    if (index >= 0) this.data.toolCalls.splice(index, 1);
  }

  /** 驳回后移除从未落盘的调用记录，避免留下「目标已删除」的幽灵审计行。 */
  dropPendingToolCall(pendingId: string): boolean {
    const index = this.data.toolCalls.findIndex(
      (item) => item.pendingId === pendingId && item.held
    );
    if (index < 0) return false;
    this.data.toolCalls.splice(index, 1);
    this.scheduleSave(2000);
    return true;
  }

  reviewChange(key: string, decision: "kept" | "reverted"): void {
    this.data.reviewedChanges[key] = { decision, time: new Date().toISOString() };
    // 审查记录也要有上限，避免长年使用后无限增长。
    const keys = Object.keys(this.data.reviewedChanges);
    if (keys.length > 1000) {
      for (const old of keys.slice(0, keys.length - 1000)) delete this.data.reviewedChanges[old];
    }
    this.logDiagnostic("storage", `Agent 变更已审查：${decision}`, key);
    this.scheduleSave();
  }

  /** 记录一次待审写入的人工决定，供变更时间线审计（含驳回）；只保留最近 500 条，更早的会被挤出。 */
  recordWriteDecision(
    record: {
      id: string;
      tool: string;
      agent: string;
      path: string;
      beforeHash?: string;
      afterHash?: string;
      snapshotId?: string;
      changeSetId?: string;
      rationale?: string;
      previewTruncated?: boolean;
      taskGuard?: PendingWriteRecord["taskGuard"];
      request?: PendingWriteRecord["request"];
    },
    decision: WriteDecisionRecord["decision"],
    reason?: string
  ): void {
    this.data.writeDecisions ??= [];
    this.data.writeDecisions.unshift({
      id: `decision:${record.id}:${decision}`,
      time: new Date().toISOString(),
      pendingId: record.id,
      ...(record.taskGuard ? { taskId: record.taskGuard.taskId, taskRevision: record.taskGuard.revision, taskCommandId: record.taskGuard.commandId } : {}),
      ...(record.request?.kind === "task_transition" ? { taskId: String(record.request.args.id), taskRevision: Number((record.request.args.command as { revision?: number } | undefined)?.revision), taskCommandId: String((record.request.args.command as { commandId?: string } | undefined)?.commandId ?? "") } : {}),
      ...(record.changeSetId ? { changeSetId: this.redact(record.changeSetId) } : {}),
      ...(record.rationale ? { rationale: this.redact(record.rationale) } : {}),
      decision,
      tool: this.redact(record.tool),
      agent: this.redact(record.agent),
      path: this.redact(record.path),
      ...(reason ? { reason: this.redact(reason) } : {}),
      ...(record.beforeHash ? { beforeHash: record.beforeHash } : {}),
      ...(record.afterHash ? { afterHash: record.afterHash } : {}),
      ...(record.snapshotId ? { snapshotId: record.snapshotId } : {}),
      ...(record.previewTruncated ? { previewTruncated: true } : {}),
    });
    this.prune(this.data.writeDecisions, DECISIONS_CAP, "decisions");
    this.scheduleSave();
  }

  /** 待审队列变化请求一次软刷新：confirm 阶段没有文件写入事件，界面不会自己更新。
   *  可选调用以兼容测试里的简易 plugin mock。 */
  private requestPendingRefresh(): void {
    const plugin = this.plugin as unknown as { refreshViews?: (soft?: boolean) => void };
    plugin.refreshViews?.(true);
  }

  /** 挂起一条 confirm 模式的待审写入；队列满时拒绝新挂起并返回 false。
   *  不能静默挤掉旧记录：对应 held 调用会永久悬空，审批链出现无法解释的缺口。 */
  addPendingWrite(record: PendingWriteRecord): boolean {
    if (this.data.pendingWrites.length >= 100) return false;
    this.data.pendingWrites.unshift(record);
    this.scheduleSave(2000);
    this.requestPendingRefresh();
    return true;
  }

  /** 按 id 移除挂起项并返回被移除的记录（找不到返回 undefined）。 */
  removePendingWrite(id: string): PendingWriteRecord | undefined {
    const index = this.data.pendingWrites.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const [removed] = this.data.pendingWrites.splice(index, 1);
    this.scheduleSave(2000);
    this.requestPendingRefresh();
    return removed;
  }

  /** 启动对账：目标已不存在的待审写入标记 stale，返回新标记数。 */
  reconcilePending(exists: (path: string) => boolean): number {
    const marked = reconcilePendingWrites(this.data.pendingWrites, exists);
    if (marked > 0) this.scheduleSave(2000);
    return marked;
  }

  /** 删除/重命名事件即时标记失效待审项。 */
  markPendingWritesStale(paths: string[]): number {
    const marked = markStaleByPaths(this.data.pendingWrites, paths);
    if (marked > 0) this.scheduleSave(2000);
    return marked;
  }

  /** 采纳期间豁免 stale 标记的待审 id：同源 patch 依次采纳时，落盘会触发 modify，
   *  若在这里把同源其他项标 stale，随后的 rebase 就跳过它们，最终留下幽灵 stale 项。 */
  private staleExempt = new Set<string>();

  exemptFromStale(ids: string[]): void {
    for (const id of ids) this.staleExempt.add(id);
  }

  clearStaleExempt(ids: string[]): void {
    for (const id of ids) this.staleExempt.delete(id);
  }

  /** 修改事件：挂起后目标内容被改（或新建目标被抢先创建）→ 标记失效，
   *  与 approvePendingWrite 的哈希复验同一口径，避免批准旧预览落盘新内容。 */
  async markPendingWritesChanged(paths: string[]): Promise<number> {
    const targets = new Set(paths);
    let marked = 0;
    for (const record of this.data.pendingWrites ?? []) {
      if (record.stale || this.staleExempt.has(record.id) || !targets.has(record.path)) continue;
      const file = this.plugin.app.vault.getAbstractFileByPath(record.path);
      if (record.expectAbsent) {
        if (file instanceof TFile) {
          record.stale = true;
          marked += 1;
        }
        continue;
      }
      // 条目式写入没有全文快照，内容变动不据此失效（仍由删除/重命名事件处理）。
      if (record.before === "") continue;
      if (!(file instanceof TFile)) {
        record.stale = true;
        marked += 1;
        continue;
      }
      if (record.beforeHash) {
        const current = await this.plugin.app.vault.read(file);
        if (contentHash(current) !== record.beforeHash) {
          record.stale = true;
          marked += 1;
        }
      }
    }
    if (marked > 0) this.scheduleSave(2000);
    return marked;
  }

  /** 采纳一条后，把同 path 且同源（beforeHash 相同）的其余待审项基线更新到当前内容。
   *  这些 patch 都基于同一份原文生成、本就打算依次应用；采纳第一条后文件变了，
   *  若不更新 beforeHash，其余会被 vault modify 事件误标 stale（「目标内容被修改」）。
   *  落盘仍走 replayPending 按原请求重新定位，因此只更新基线不影响补丁语义。
   *  after 预览仍是相对最初版本的结果，UI 需提示「同源批量写入」。 */
  async rebasePendingAfterApprove(
    path: string,
    oldBeforeHash: string,
    /** 传入时用于重算 after 预览（基于当前内容 + 原 patch 请求），让「采纳后内容」显示全部叠加结果。 */
    recomputeAfter?: (current: string, record: PendingWriteRecord) => string | null
  ): Promise<number> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return 0;
    // 只 await 一次，之后同步更新全部，避免 modify 事件在更新中途误标 stale。
    const current = await this.plugin.app.vault.read(file);
    const newHash = contentHash(current);
    let rebased = 0;
    for (const record of this.data.pendingWrites ?? []) {
      if (record.path !== path || record.stale || record.beforeHash !== oldBeforeHash) continue;
      record.beforeTruncated = current.length > 256 * 1024;
      record.before = record.beforeTruncated ? current.slice(0, 256 * 1024) : current;
      record.beforeHash = newHash;
      // 重算预览：锚点仍在时 after = 当前内容 + 本条 patch；锚点丢了就保留旧预览（落盘也会失败）。
      if (recomputeAfter) {
        const next = recomputeAfter(current, record);
        if (next !== null) {
          record.expectedAfterHash = contentHash(next);
          record.afterTruncated = record.request.kind !== "write_note" && next.length > 256 * 1024;
          record.after = record.afterTruncated ? next.slice(0, 256 * 1024) : next;
        } else { record.stale = true; }
      }
      rebased += 1;
    }
    if (rebased > 0) this.scheduleSave(2000);
    return rebased;
  }

  /** 重新校验失效待审项：目标仍在且内容哈希与 beforeHash 一致时撤销 stale。
   *  用于修复启动索引未就绪导致的误标；真正被删除/移动/改过内容的仍保持失效。 */
  async revalidatePendingStale(id: string): Promise<boolean> {
    const record = this.data.pendingWrites.find((item) => item.id === id);
    if (!record?.stale || record.transactionState === "failed" || record.transactionState === "applying") return false;
    const file = this.plugin.app.vault.getAbstractFileByPath(record.path);
    if (record.expectAbsent) {
      if (file instanceof TFile) return false;
    } else {
      if (!(file instanceof TFile)) return false;
      if (record.beforeHash && contentHash(await this.plugin.app.vault.read(file)) !== record.beforeHash) {
        return false;
      }
    }
    record.stale = false;
    this.scheduleSave(2000);
    return true;
  }

  addSnapshot(record: SnapshotRecord): void {
    this.data.snapshots.unshift(record);
    const cap = clampRetention(this.data.settings.retentionSnapshots, 200);
    this.prune(this.data.snapshots, cap, "snapshots");
    this.scheduleSave(2000);
  }

  addFocusSession(record: FocusSessionRecord): void {
    this.data.focusSessions.unshift(record);
    if (this.data.focusSessions.length > 500) this.data.focusSessions.length = 500;
    this.scheduleSave();
  }
}
