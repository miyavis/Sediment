import { Notice, type App, type TFile } from "obsidian";
import { normalizeFolder } from "../utils/vault";
import { t } from "../i18n";

export interface KnowledgeBranch {
  children: Map<string, KnowledgeBranch>;
  files: TFile[];
  count: number;
}

function branch(): KnowledgeBranch {
  return { children: new Map(), files: [], count: 0 };
}

export function knowledgeTree(files: TFile[], folder: string): KnowledgeBranch {
  const root = branch();
  const base = normalizeFolder(folder);
  if (!base) return root;
  const prefix = base + "/";
  for (const file of files) {
    if (!file.path.startsWith(prefix)) continue;
    const parts = file.path.slice(prefix.length).split("/");
    parts.pop();
    let node = root;
    node.count++;
    for (const name of parts) {
      let child = node.children.get(name);
      if (!child) {
        child = branch();
        node.children.set(name, child);
      }
      node = child;
      node.count++;
    }
    node.files.push(file);
  }
  return root;
}

export async function openKnowledge(app: App, path: string, newTab = false): Promise<void> {
  const { workspace, vault } = app;
  const file = vault.getFileByPath(path);
  if (!file) { new Notice(t("笔记不存在或已移动")); return; }
  try {
    await workspace.getLeaf(newTab).openFile(file, { active: true });
  } catch {
    new Notice(t("无法打开知识笔记"));
    return;
  }
  // File Explorer is optional. Resolve its view after revealing a deferred leaf.
  try {
    const leaf = workspace.getLeavesOfType("file-explorer")[0];
    if (!leaf) return;
    await workspace.revealLeaf(leaf);
    const explorer = leaf.view as unknown as { revealInFolder?: (target: TFile) => void | Promise<void> };
    if (explorer.revealInFolder) {
      await explorer.revealInFolder(file);
      return;
    }
    if (workspace.getActiveFile()?.path === file.path) {
      const host = app as App & { commands?: { executeCommandById: (id: string) => boolean } };
      host.commands?.executeCommandById("file-explorer:reveal-active-file");
    }
  } catch {
    // Opening a note must still work if the core explorer is unavailable.
  }
}
