import type { TFile, Vault } from "obsidian";
import type { Store } from "../data/store";
import { capturedPortion, countWords, noteDateKey } from "../tracker";
import { isPathInFolders, pluginOwnedFolders } from "../utils/vault";

export interface RebuildResult {
  scanned: number;
  filledDays: number;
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
 * 全库历史重建：按 frontmatter created/date（回退 ctime）把存量笔记归到对应日期，
 * 只补齐「没有任何记录」的空日期，不覆盖已有统计，避免抹掉编辑会话等过程数据。
 * Agent 写入的笔记（frontmatter source: agent）与插件自身产出目录不计入。
 * 小时/目录/捕获分布与 tracker 同口径回填，否则重建后的图表与贡献分对不上。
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
    const words = countWords(text);
    if (words === 0) return;
    scanned += 1;
    const created = new Date(file.stat.ctime);
    const key = noteDateKey(text, created);
    const bucket = byDate.get(key) ?? emptyBucket();
    bucket.notes += 1;
    bucket.words += words;
    bucket.captured += capturedPortion(words);
    bucket.hourly[created.getHours()] += words;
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
    if (!isEmpty) continue;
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
  }
  store.recomputeContributions();
  return { scanned, filledDays, notes, words, skipped };
}
