import { Notice } from "obsidian";
import type { SedimentPlugin } from "../main";
import type { PersistedPomodoro } from "../types";
import { t } from "../i18n";
import { dateKey, hhmm } from "../utils/dates";

export type PomodoroMode = "focus" | "short" | "long";

export interface PomodoroState {
  mode: PomodoroMode;
  remaining: number;
  running: boolean;
  completed: number;
  /** 检测到另一个存活实例时为 true，本实例番茄功能禁用。 */
  disabled: boolean;
}

/** 可注入依赖：测试用假时钟、假定时器与内存化释放标记存储驱动。 */
export interface PomodoroDeps {
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => number;
  /** 正常退出标记存储，默认 window.localStorage；不可用时退回纯心跳检测。 */
  storage?: PomodoroStorage;
}

/** 仅需 localStorage 的读写能力，便于测试注入。 */
export interface PomodoroStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const DURATION: Record<PomodoroMode, number> = {
  focus: 25 * 60,
  short: 5 * 60,
  long: 15 * 60,
};

/** 心跳写入间隔：运行/暂停都写，证明本实例存活。 */
const HEARTBEAT_INTERVAL_MS = 15_000;
/** 心跳新鲜度阈值：60s 内有心跳视为另一实例存活。 */
const INSTANCE_ALIVE_MS = 60_000;

/**
 * 纯函数口径：专注时长采集开关是唯一总闸。
 * settings 缺失（老数据 / 测试桩未注入）按开启处理，只有显式 false 才关闸。
 */
function isFocusTrackingOn(settings: { focusTrackingEnabled?: boolean } | undefined): boolean {
  return settings?.focusTrackingEnabled !== false;
}

/**
 * 纯函数口径：这条持久化记录是否属于「另一个仍存活的实例」。
 * 上一个实例正常退出（releasedId 命中其标识）时视为已释放，不再判活。
 */
function isForeignLiveSession(
  saved: PersistedPomodoro,
  instanceId: string,
  now: number,
  releasedId: string | null
): boolean {
  if (!saved.instanceId || saved.instanceId === instanceId) return false;
  if (releasedId === saved.instanceId) return false;
  return typeof saved.heartbeatAt === "number" && now - saved.heartbeatAt < INSTANCE_ALIVE_MS;
}

/** localStorage 在受限环境可能抛错；拿不到就只靠心跳，不影响番茄功能。 */
function defaultStorage(): PomodoroStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** 释放标记按库隔离：同一 Obsidian 安装下所有库共用 localStorage 源。 */
function releaseKeyFor(plugin: SedimentPlugin): string {
  const vault = (
    plugin as unknown as {
      app?: { vault?: { getName?(): string; adapter?: { getBasePath?(): string } } };
    }
  ).app?.vault;
  try {
    const base = vault?.adapter?.getBasePath?.() ?? vault?.getName?.() ?? "default";
    return `sediment:pomodoro-released:${base}`;
  } catch {
    return "sediment:pomodoro-released:default";
  }
}

/**
 * 内置番茄钟：不依赖其它插件，完成后把专注分钟记进当天（实测口径），
 * 并写入会话日志。状态持久化到 data.json；计时以时间戳为基准，
 * tick 按 now - startedAt 换算剩余时间，后台节流/休眠不再漂移。
 * 到期补记归属实际到期日期，而非补记执行时的"今天"。
 * 加载时按 data.json 内的实例标识 + 心跳做单实例检测，多开时禁用本实例番茄。
 */
export class PomodoroManager {
  private mode: PomodoroMode = "focus";
  private remaining = DURATION.focus;
  private running = false;
  private completed = 0;
  /** 本段运行起点（epoch ms）；暂停时为 null。 */
  private runStartedAt: number | null = null;
  /** 本段运行开始时的剩余秒数。 */
  private runStartRemaining = DURATION.focus;
  private disabled = false;
  private lastHeartbeatAt = 0;
  private readonly instanceId: string;
  private readonly now: () => number;
  private readonly storage: PomodoroStorage | undefined;
  private readonly releaseKey: string;
  private listeners = new Set<() => void>();
  private statusEl: HTMLElement | null = null;

  private interval?: number;
  private initialized = false;

  constructor(private plugin: SedimentPlugin, deps: PomodoroDeps = {}, active = true) {
    this.now = deps.now ?? (() => Date.now());
    this.instanceId = `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.storage = deps.storage ?? defaultStorage();
    this.releaseKey = releaseKeyFor(plugin);
    if (active) this.setActive(true, deps);
  }

  setActive(active: boolean, deps: PomodoroDeps = {}): void {
    if (active === (this.interval !== undefined)) return;
    if (!active) {
      if (this.running) this.pause();
      window.clearInterval(this.interval);
      this.interval = undefined;
      this.statusEl?.remove();
      this.statusEl = null;
      return;
    }
    if (!this.initialized) this.restore();
    this.initialized = true;
    this.statusEl = this.plugin.addStatusBarItem();
    this.updateStatus();
    const setIntervalFn = deps.setInterval ?? ((fn, ms) => window.setInterval(fn, ms));
    this.interval = setIntervalFn(() => this.tick(), 1000);
    this.plugin.registerInterval(this.interval);
  }

  /** 恢复上次状态；运行中离开的这段时间按真实流逝扣减，到期补记归属实际到期日。 */
  private restore(): void {
    // 总闸优先：采集关闭时不恢复、不补记、不做多开检测，也不写任何持久化状态。
    if (!this.trackingAllowed()) return;
    const saved = this.plugin.store.data.pomodoro;
    if (!saved) return;
    // 上一个实例正常退出时会留下标记：即使心跳还在 60s 窗口内，也视为已释放。
    const releasedId = this.readReleased();
    const cleanExit = !!saved.instanceId && releasedId === saved.instanceId;
    if (cleanExit) this.clearReleased();
    if (isForeignLiveSession(saved, this.instanceId, this.now(), releasedId)) {
      // 另一实例仍存活：不恢复、不写入，避免干扰对方计时与心跳。
      this.disabled = true;
      new Notice(t("检测到另一个实例正在使用专注计时，本实例已禁用，可在知识地层页点击接管恢复"));
      return;
    }
    this.mode = saved.mode;
    this.completed = saved.completed;
    this.remaining = saved.remaining;
    this.running = saved.running;
    if (this.running) {
      // 新数据按 startedAt/startRemaining 换算；旧数据回退 savedAt/remaining。
      const validStamp = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value) && value > 0;
      // 脏数据（startedAt/savedAt 缺失或 0）不能当成 1970 时间戳补记。
      const recovered = !validStamp(saved.startedAt) && !validStamp(saved.savedAt);
      const startedAt = validStamp(saved.startedAt) ? saved.startedAt
        : validStamp(saved.savedAt) ? saved.savedAt : this.now();
      const startRemaining =
        typeof saved.startRemaining === "number" && Number.isFinite(saved.startRemaining)
          ? saved.startRemaining
          : saved.remaining;
      const elapsed = recovered ? 0 : Math.max(0, Math.floor((this.now() - startedAt) / 1000));
      this.remaining = startRemaining - elapsed;
      this.runStartedAt = startedAt;
      this.runStartRemaining = startRemaining;
      if (this.remaining <= 0) {
        // 离开期间番茄已到点：补记到实际到期日并进入休息，不重复弹通知。
        this.complete(true, startedAt + startRemaining * 1000);
      }
    }
    // 接管后立即持久化本实例 instanceId + 心跳，把多开检测的接管窗口从 15s 缩到近零。
    this.persist();
  }

  /**
   * 唯一总闸：store.settings.focusTrackingEnabled 为 false 时立即停掉进行中的会话
   * 且不记账，清掉持久化的进行中会话（避免重启后被 restore 恢复出来），
   * 并清空状态栏的计时文本。返回 false 时调用方必须立刻返回，
   * 不得再产生任何计时 / 记账副作用。
   */
  private trackingAllowed(): boolean {
    if (isFocusTrackingOn(this.plugin.store.settings)) return true;
    this.haltWithoutAccounting();
    return false;
  }

  /**
   * 关闭采集后的停机：只清运行态与「进行中」的持久化会话，
   * 绝不触碰 day.focusMinutes / focusSessions / completed（用户已明确关闭采集）。
   */
  private haltWithoutAccounting(): void {
    const saved = this.plugin.store.data.pomodoro;
    const inProgress = this.running || this.runStartedAt !== null || saved?.running === true;
    // 丢弃这段进行中的会话：剩余时间回到整段，避免重新开启后用半截时间补记一整段。
    this.running = false;
    this.runStartedAt = null;
    this.remaining = DURATION[this.mode];
    // 另一存活实例的记录不碰，避免干扰对方的计时与心跳（与 restore 的多开检测同口径）。
    const foreignLive = saved
      ? isForeignLiveSession(saved, this.instanceId, this.now(), this.readReleased())
      : false;
    if (inProgress && saved && !foreignLive) {
      // 整条清空：重启后 restore 不会把这段会话恢复出来并补记。
      this.plugin.store.data.pomodoro = null;
      this.plugin.store.scheduleSave();
    }
    // 直接清空状态栏：不经 updateStatus，避免再次进门禁造成递归。
    this.statusEl?.setText("");
  }

  /** 运行中按时间戳换算剩余秒数；暂停时 remaining 即权威值。 */
  private currentRemaining(): number {
    if (this.running && this.runStartedAt !== null) {
      return this.runStartRemaining - Math.floor((this.now() - this.runStartedAt) / 1000);
    }
    return this.remaining;
  }

  private persist(): void {
    if (this.disabled) return;
    const now = this.now();
    this.plugin.store.data.pomodoro = {
      mode: this.mode,
      remaining: Math.max(0, this.currentRemaining()),
      running: this.running,
      completed: this.completed,
      savedAt: now,
      startedAt: this.running ? this.runStartedAt : null,
      startRemaining: this.runStartRemaining,
      instanceId: this.instanceId,
      heartbeatAt: now,
    };
    this.lastHeartbeatAt = now;
    this.plugin.store.scheduleSave();
  }

  private readReleased(): string | null {
    try {
      return this.storage?.getItem(this.releaseKey) ?? null;
    } catch {
      return null;
    }
  }

  private writeReleased(instanceId: string): void {
    try {
      this.storage?.setItem(this.releaseKey, instanceId);
    } catch {
      // 存储不可用：退回心跳兜底。
    }
  }

  private clearReleased(): void {
    try {
      this.storage?.removeItem(this.releaseKey);
    } catch {
      // 清不掉也只是多一条过期标记，不匹配后续实例标识即忽略。
    }
  }

  /**
   * 正常卸载（关窗/禁用插件/重载）时调用：给当前持有者写同步释放标记，
   * 下次启动立即接管，避免把 60s 内的正常重开误判成另一存活实例。
   * 崩溃退出不会走到这里，仍由心跳新鲜度兜底。
   */
  shutdown(): void {
    // 总闸：采集关闭时只剩「停机 + 清持久化」，不再写释放标记、不碰对方实例状态。
    if (!this.trackingAllowed()) return;
    if (this.disabled) return;
    const saved = this.plugin.store.data.pomodoro;
    if (!saved || saved.instanceId !== this.instanceId) return;
    this.writeReleased(this.instanceId);
    // 同步失效心跳：即使 onunload 的异步保存没赶上，重开也不会误判。
    saved.heartbeatAt = 0;
  }

  state(): PomodoroState {
    // 读接口保持纯读：不在这里停机或清持久化（GET /pomodoro 与看板渲染都不该改写 data.json）。
    // 关闭采集后的停机由 tick（≤1s）与各写入口自己的闸门负责，restore 关闭时也不会恢复会话。
    return {
      mode: this.mode,
      remaining: Math.max(0, this.currentRemaining()),
      running: this.running,
      completed: this.completed,
      disabled: this.disabled,
    };
  }

  subscribe(callback: () => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  start(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) {
      this.takeOver();
      return;
    }
    if (this.running) return;
    this.runStartedAt = this.now();
    this.runStartRemaining = this.remaining;
    this.running = true;
    this.persist();
    this.emit();
  }

  pause(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) return;
    this.remaining = Math.max(0, this.currentRemaining());
    this.running = false;
    this.runStartedAt = null;
    this.persist();
    this.emit();
  }

  reset(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) return;
    this.running = false;
    this.runStartedAt = null;
    this.remaining = DURATION[this.mode];
    this.persist();
    this.emit();
  }

  skip(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) return;
    this.running = false;
    this.runStartedAt = null;
    this.mode = this.mode === "focus" ? (this.completed % 4 === 3 ? "long" : "short") : "focus";
    this.remaining = DURATION[this.mode];
    this.persist();
    this.emit();
  }

  /** 用户显式接管：清除误判的禁用状态，以本实例重新持有心跳。 */
  takeOver(): void {
    if (!this.trackingAllowed()) return;
    if (!this.disabled) return;
    this.clearReleased();
    this.disabled = false;
    this.running = false;
    this.runStartedAt = null;
    this.remaining = DURATION.focus;
    this.mode = "focus";
    this.persist();
    this.emit();
    new Notice(t("已接管专注计时，本实例可正常使用"));
  }

  toggle(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) {
      // 控制台/命令等无 UI 入口时，toggle 直接尝试接管，不让用户卡死。
      this.takeOver();
      return;
    }
    if (this.running) this.pause();
    else this.start();
  }

  private tick(): void {
    if (!this.trackingAllowed()) return;
    if (this.disabled) return;
    if (this.running) {
      this.remaining = this.currentRemaining();
      if (this.remaining <= 0) {
        // 即使 tick 迟到（休眠/节流），也按实际到期时刻补记。
        const expiry = (this.runStartedAt ?? this.now()) + this.runStartRemaining * 1000;
        this.complete(false, expiry);
      }
      this.emit();
    }
    if (this.now() - this.lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) this.persist();
  }

  private complete(silent = false, completedAt?: number): void {
    // 兜底闸门：无论从哪条路径进来，采集关闭时一律不记账。
    if (!this.trackingAllowed()) return;
    const at = new Date(completedAt ?? this.now());
    if (this.mode === "focus") {
      this.completed += 1;
      const dayKey = dateKey(at);
      this.plugin.store.updateDay(dayKey, (day) => {
        day.focusMinutes += 25;
      });
      this.plugin.store.addFocusSession({
        date: dayKey,
        time: hhmm(at),
        mode: "focus",
        minutes: 25,
        source: "measured",
      });
      if (!silent) new Notice(t("专注完成，已记入 25 分钟（实测）"));
    } else if (!silent) {
      new Notice(t("休息结束"));
    }
    this.mode = this.mode === "focus" ? (this.completed % 4 === 0 ? "long" : "short") : "focus";
    this.remaining = DURATION[this.mode];
    this.running = false;
    this.runStartedAt = null;
    this.persist();
  }

  private emit(): void {
    this.updateStatus();
    for (const listener of this.listeners) listener();
  }

  private updateStatus(): void {
    if (!this.statusEl) return;
    // 总闸：关闭采集时状态栏不得显示计时（haltWithoutAccounting 已清空文本）。
    if (!this.trackingAllowed()) return;
    if (this.disabled) {
      this.statusEl.setText(t("专注计时已禁用"));
      return;
    }
    const remaining = Math.max(0, this.currentRemaining());
    const minutes = String(Math.floor(remaining / 60)).padStart(2, "0");
    const seconds = String(remaining % 60).padStart(2, "0");
    const mode = this.mode === "focus" ? t("专注") : this.mode === "short" ? t("短休") : t("长休");
    this.statusEl.setText(`${this.running ? "▶" : "⏸"} ${mode} ${minutes}:${seconds}`);
  }
}