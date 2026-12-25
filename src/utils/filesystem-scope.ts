/** Native IO is limited to two reviewed boundaries: plugin-owned files inside
 * the vault and explicit external client config files. Never follow links
 * inside those boundaries. This is a preflight guard, not an OS sandbox. */
import type { Vault } from "obsidian";
import {
  ensureDirectory, nativeFileInfo, nativeResolve, nativeRelative, nativeIsAbsolute,
  nativeDirname, nativeJoin, realPath, type NativeFileInfo,
} from "./node";
import { vaultGetFullPath } from "./vault";

export function ordinaryFileInfo(path: string): NativeFileInfo | null {
  const info = nativeFileInfo(path);
  if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) {
    throw new Error("Unsafe native file: expected a regular, unlinked file");
  }
  return info;
}

export function safeSnapshotName(name: unknown): boolean {
  if (typeof name !== "string" || !name || name === "." || name.includes("..") || /[. ]$/.test(name)) return false;
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (char === "/" || char === "\\" || char === ":" || code < 32 || code === 127) return false;
  }
  return true;
}

type OwnedArea = "backups" | "mcp-server";
/** Resolve a fixed plugin-owned directory or file. Each component is checked
 * individually; missing directories are created only for an explicit write. */
export function ownedVaultPath(vault: Vault, area: OwnedArea, name?: string, createParents = false): string {
  if (name !== undefined && (area === "mcp-server" ? name !== "index.mjs" : !safeSnapshotName(name))) {
    throw new Error("Invalid plugin-owned filename");
  }
  return ownedLocation(vault, [area], name, createParents);
}

export function ownedDataFile(vault: Vault): string {
  return ownedLocation(vault, [], "data.json", false);
}

function ownedLocation(vault: Vault, subdirs: string[], name: string | undefined, createParents: boolean): string {
  const config = vault.configDir;
  const segments = config.split("/");
  if (!segments.length || segments.some(part => !safeSnapshotName(part))) throw new Error("Invalid vault config directory");
  const root = vaultGetFullPath(vault, "");
  const dirs = [...segments, "plugins", "sediment", ...subdirs];
  const relative = [...dirs, ...(name === undefined ? [] : [name])].join("/");
  const supplied = vaultGetFullPath(vault, relative);
  if (!root || !supplied || !nativeIsAbsolute(root) || !nativeIsAbsolute(supplied)) throw new Error("Vault path is unavailable");
  const expected = nativeJoin(nativeResolve(root), relative);
  if (nativeRelative(expected, nativeResolve(supplied)) !== "") throw new Error("Vault adapter path does not match the plugin-owned location");
  const canonicalRoot = realPath(root);
  let cursor = canonicalRoot;
  for (const part of dirs) {
    cursor = nativeJoin(cursor, part);
    let item = nativeFileInfo(cursor);
    if (!item && createParents) {
      ensureDirectory(cursor, { recursive: false });
      item = nativeFileInfo(cursor);
    }
    if (item && (!item.isDirectory() || item.isSymbolicLink() || nativeRelative(cursor, realPath(cursor)) !== "")) {
      throw new Error("Unsafe plugin directory: linked or non-directory");
    }
  }
  if (name === undefined) return cursor;
  const file = nativeJoin(cursor, name);
  ordinaryFileInfo(file);
  return file;
}

/** The caller supplies an already approved client path. Refuse relative paths,
 * linked parent directories, symlinks/hardlinks and non-regular files. */
export function checkedClientFile(path: string): string {
  if (!nativeIsAbsolute(path)) throw new Error("Client configuration must be an absolute path");
  const target = nativeResolve(path);
  const parent = nativeDirname(target);
  if (nativeRelative(parent, realPath(parent)) !== "") throw new Error("Linked client configuration directory is not supported");
  ordinaryFileInfo(target);
  return target;
}
