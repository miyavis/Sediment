import type { TFile, Vault } from "obsidian";
import type { Store } from "../data/store";
import type { SedimentSettings } from "../types";
import { capWordsFor, capturedPortion, countWords, noteDateKey } from "../tracker";
import { isPathInFolders, pluginOwnedFolders } from "../utils/vault";

export interface RebuildResult {
  scanned: number;
  filledDays: number;
  /** 已有计数、只补齐了空分布字段的天数（已有统计一字不改） */
  backfilledDays: number;
  notes: number;
  words: number;
  /** 读取失败跳过的笔记数（不静默丢失，调用方需提示用户） */
  skipped: number;
}

/** 并发读取上限：万级笔记下既不再逐篇串行等待，也不一次性打开全部文件。 */
const READ_CONCURRENCY = 8;

interface DayBucket {
  notes: number;
  words: number;
  captured: number;
  hourly: number[];
  folders: Map<string, number>;
}

function emptyBucket(): DayBucket {
  return { notes: 0, words: 0, captured: 0, hourly: Array.from({ length: 24 }, () => 0), folders: new Map() };
}

/**
 * 单次写入封顶：必须与实时统计完全一致，否则重建出的字数和实时统计对不上。
 * 规则只有 tracker.ts 的 capWordsFor 一份实现，重建直接复用同一个纯函数，
 * 不在重建里另写一份规则，口径不会漂移。
 */
function capWords(words: number, settings: SedimentSettings): number {
  return capWordsFor(words, settings);
}

/**
 * 归档小时：实时统计按事件发生时刻（tracker 用 clock.now()）归档，
 * 重建拿不到事件时刻，退而用文件最后修改时间——它最接近「这些字是什么时候写下的」。
 * mtime 缺失（老元数据/测试桩）时回退 ctime；这是与实时统计之间如实存在的残留差异。
 */
function archiveHour(file: TFile): number {
  const stamp = file.stat.mtime > 0 ? file.stat.mtime : file.stat.ctime;
  const hour = new Date(stamp).getHours();
  return Number.isInteger(hour) ? hour : 0;
}

/**
 * 全库历史重建：按 frontmatter created/date（回退 ctime）把存量笔记归到对应日期，
 * 空白日期补齐计数，已有数据的历史天只补「分布字段为空」的项，绝不覆盖已有统计，
 * 避免抹掉编辑会话等过程数据。
 * Agent 写入的笔记（frontmatter source: agent）与插件自身产出目录不计入。
 * 词数封顶、捕获与分布口径与 tracker 一致，否则重建后的图表与贡献分对不上。
 */
export async function rebuildHistory(store: Store, vault: Vault): Promise<RebuildResult> {
  const settings = store.settings;
  const excluded = pluginOwnedFolders(settings);

  const files = vault.getMarkdownFiles().filter((file) => !isPathInFolders(file.path, excluded));
  const byDate = new Map<string, DayBucket>();
  let scanned = 0;
  let skipped = 0;

  const absorb = (file: TFile, text: string): void => {
    if (/^source\s*:\s*agent\b/m.test(text.slice(0, 800))) return;
    const raw = countWords(text);
    if (raw === 0) return;
    scanned += 1;
    const created = new Date(file.stat.ctime);
    const key = noteDateKey(text, created);
    // 与实时统计同口径：先过单次写入封顶，捕获与分布都按封顶后的词数算。
    const words = capWords(raw, settings);
    const bucket = byDate.get(key) ?? emptyBucket();
    bucket.notes += 1;
    bucket.words += words;
    bucket.captured += capturedPortion(words);
    bucket.hourly[archiveHour(file)] += words;
    const folder = file.parent?.path ?? "/";
    bucket.folders.set(folder, (bucket.folders.get(folder) ?? 0) + words);
    byDate.set(key, bucket);
  };

  // 有界并发：固定数量的 worker 轮流取下一篇，读取失败只记 skipped 不中断整轮。
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < files.length) {
      const file = files[cursor];
      cursor += 1;
      let text = "";
      try {
        text = await vault.cachedRead(file);
      } catch {
        skipped += 1;
        continue;
      }
      absorb(file, text);
    }
  };
  const workers = Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, () => worker());
  await Promise.all(workers);

  let filledDays = 0;
  let backfilledDays = 0;
  let notes = 0;
  let words = 0;
  for (const [key, bucket] of byDate) {
    const existing = store.data.days[key];
    const isEmpty =
      !existing ||
      (existing.wordsAdded === 0 &&
        existing.aiWordsAdded === 0 &&
        (existing.hourlyWords ?? []).every((value) => !value) &&
        existing.notesCreated === 0 &&
        existing.edits === 0 &&
        existing.tasksCompleted === 0 &&
        existing.focusMinutes === 0);
    if (isEmpty) {
      store.updateDay(key, (day) => {
        day.notesCreated = bucket.notes;
        day.wordsAdded = bucket.words;
        day.capturedWords = bucket.captured;
        day.hourlyWords = [...bucket.hourly];
        day.folderWords = Object.fromEntries(bucket.folders);
      });
      filledDays += 1;
      notes += bucket.notes;
      words += bucket.words;
      continue;
    }
    // 已有部分数据的天：只补「分布字段为空」的项，计数一律不覆盖——
    // 编辑会话/任务/专注等过程数据只有实时统计采得到，重建扫不出来，覆盖即等于抹掉。
    const hourlyEmpty = (existing.hourlyWords ?? []).every((value) => !value);
    const foldersEmpty = Object.values(existing.folderWords ?? {}).every((value) => !value);
    const capturedEmpty = !existing.capturedWords;
    if (!hourlyEmpty && !foldersEmpty && !capturedEmpty) continue;
    store.updateDay(key, (day) => {
      if (hourlyEmpty) day.hourlyWords = [...bucket.hourly];
      if (foldersEmpty) day.folderWords = Object.fromEntries(bucket.folders);
      if (capturedEmpty) day.capturedWords = bucket.captured;
    });
    backfilledDays += 1;
  }
  store.recomputeContributions();
  return { scanned, filledDays, backfilledDays, notes, words, skipped };
}
