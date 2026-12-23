// 可重复的纯函数基准：统计贡献分计算在 1k/10k/100k 天样本上的耗时与堆内存。
// 不依赖真实 vault，也不上传任何数据；结果用于发现明显退化，而非绝对性能指标。
import { bundleTest } from "./bundle-test.mjs";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outfile = path.join(root, "tests", ".bench.bundle.cjs");

await bundleTest(path.join(root, "src", "types.ts"), outfile);

const require = Module.createRequire(import.meta.url);
const { computeContribution, createEmptyDay, DEFAULT_SETTINGS } = require(outfile);

// Exercise the dashboard data path separately from DOM rendering.
const scanBundle = path.join(root, "tests", ".scan.bundle.cjs");
await bundleTest(path.join(root, "src", "views", "dashboard", "scan-cache.ts"), scanBundle);
const { scanAgentState } = require(scanBundle);
const files = Array.from({ length: 50000 }, (_, i) => ({
  path: (i % 5 ? "other/" : "kb/") + i + ".md", stat: { mtime: i * 12347 % 50000 }
}));
const begin = performance.now();
const scan = scanAgentState({
  store: { settings: { knowledgeFolder: "kb" } },
  app: { metadataCache: { getFileCache: () => null }, vault: { getMarkdownFiles: () => files } },
});
const scanned = performance.now();
let checksum = 0;
for (let i = 0; i < 30; i++) checksum += scan.knowledge.total + scan.notes.length;
if (checksum !== 600000) throw new Error("Knowledge scan count mismatch");
console.log("files=50000 scan=" + (scanned - begin).toFixed(2) + "ms 30 reads including first sort=" +
  (performance.now() - scanned).toFixed(2) + "ms cached=" + scan.notes.length);

const settings = { ...DEFAULT_SETTINGS, contributionDailyCap: 120 };
const sample = (index) => ({
  ...createEmptyDay(),
  wordsAdded: index % 300,
  notesCreated: index % 3,
  edits: index % 5,
  tasksCompleted: index % 4,
  focusMinutes: index % 50,
});

for (const count of [1000, 10000, 100000]) {
  const days = Array.from({ length: count }, (_, index) => sample(index));
  global.gc?.();
  const before = process.memoryUsage().heapUsed;
  const start = performance.now();
  let total = 0;
  for (const day of days) total += computeContribution(day, settings);
  const elapsed = performance.now() - start;
  const heap = process.memoryUsage().heapUsed - before;
  console.log(
    `days=${count}  elapsed=${elapsed.toFixed(1)}ms  heapDelta=${(heap / 1024 / 1024).toFixed(2)}MB  checksum=${total}`
  );
}
