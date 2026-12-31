// Knowledge checklists are opt-in task sources, not an extra task store.
import { taskMarkdownLines } from "./task-markdown";
import type { MemoRecord } from "../types";
import { migratedTask, type AgentTaskRecord, type TaskState } from "../agent/task-state";

export interface KnowledgeCheck { line: number; text: string }
export interface KnowledgeTaskLink {
  id: string; text: string; state: TaskState;
  sourcePath?: string; resultPath?: string; legacy: boolean;
}

export function verificationItems(markdown: string): KnowledgeCheck[] {
  let section = 0;
  const checks: KnowledgeCheck[] = [];
  for (const { line, number } of taskMarkdownLines(markdown)) {
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const depth = heading[1].length;
      if (section && depth <= section) section = 0;
      if (!section && /^(待验证事项|待验证项|待验证|open questions|to verify)$/i.test(heading[2])) section = depth;
      continue;
    }
    const checkbox = line.match(/^\s*[-*+]\s+\[ \]\s+(.+)$/);
    if (checkbox && (section || /(?:^|\s)#(?:task|todo)(?=\s|$)/i.test(checkbox[1])) && checkbox[1].trim()) {
      checks.push({ line: number, text: checkbox[1].trim() });
    }
  }
  return checks;
}

/** Only current ledger evidence counts; a stale/missing artifact is not revived by an old memo projection. */
export function linkedKnowledgeTasks(path: string, memos: MemoRecord[], records: AgentTaskRecord[] | undefined,
  readableMemo: (memo: MemoRecord) => boolean, readablePath: (value: string) => boolean): KnowledgeTaskLink[] {
  if (!readablePath(path)) return [];
  const byId = new Map((records ?? []).map(r => [r.id, r]));
  const rows: KnowledgeTaskLink[] = [];
  for (const memo of memos) {
    if (memo.archived) continue;
    const record = byId.get(memo.id) ?? migratedTask(memo);
    if (!record) continue;
    const resultPath = record.artifact?.path ?? (record.legacy && record.state === "completed" ? memo.resultPath : undefined);
    if (path !== memo.sourcePath && path !== resultPath) continue;
    if (!readableMemo(memo) || (resultPath && !readablePath(resultPath))) continue;
    rows.push({ id: memo.id, text: memo.text, state: record.state, sourcePath: memo.sourcePath, resultPath, legacy: !!record.legacy });
  }
  return rows;
}
