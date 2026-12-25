/**
 * Node 内置模块的类型化封装。
 *
 * 审核环境通常只安装 `obsidian` 类型而没有 `@types/node`，直接导入 `fs`/`http`/
 * `crypto` 会被推断为 `any`，触发一串 `no-unsafe-*` 告警。这里把用到的 API
 * 收敛到一处并显式声明最小接口，其余模块只调用这些类型化函数。
 */
import { createServer as nodeCreateServer } from "http";
import { createHash as nodeCreateHash, timingSafeEqual as nodeTimingSafeEqual } from "crypto";
import {
  chmodSync as nodeChmodSync,
  existsSync as nodeExistsSync,
  mkdirSync as nodeMkdirSync,
  lstatSync as nodeLstatSync,
  rmdirSync as nodeRmdirSync,
  readFileSync as nodeReadFileSync,
  readdirSync as nodeReaddirSync,
  realpathSync as nodeRealpathSync,
  renameSync as nodeRenameSync,
  statSync as nodeStatSync,
  unlinkSync as nodeUnlinkSync,
  writeFileSync as nodeWriteFileSync,
} from "fs";
import { homedir as nodeHomedir } from "os";
import { resolve as nodeResolve, relative as nodeRelative, dirname as nodeDirname, isAbsolute as nodeIsAbsolute, join as nodeJoin } from "path";

/** 模块导入边界的类型适配：只在此处把无类型的 Node 导入标注为明确签名。 */
function typed<T>(value: unknown): T {
  return value as T;
}

/* ---------- 文件系统 ---------- */

export const fileExists = typed<(path: string) => boolean>(nodeExistsSync);

export const ensureDirectory = typed<(path: string, options: { recursive: boolean }) => void>(
  nodeMkdirSync
);

export const readTextFile = typed<(path: string, encoding: "utf8") => string>(nodeReadFileSync);

const renameFileSync = typed<(from: string, to: string) => void>(nodeRenameSync);

export const realPath = typed<(path: string) => string>(nodeRealpathSync);
export const fileIdentity = typed<(path: string) => { dev: number; ino: number }>(nodeStatSync);

export interface NativeFileInfo {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  nlink: number;
  mtimeMs: number;
}
const lstat = typed<(path: string) => NativeFileInfo>(nodeLstatSync);
/** 不跟随链接；仅 ENOENT 视为不存在，其余错误一律向上传递。 */
export function nativeFileInfo(path: string): NativeFileInfo | null {
  try { return lstat(path); }
  catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
export const nativeResolve = typed<(...paths: string[]) => string>(nodeResolve);
export const nativeRelative = typed<(from: string, to: string) => string>(nodeRelative);
export const nativeDirname = typed<(path: string) => string>(nodeDirname);
export const nativeIsAbsolute = typed<(path: string) => boolean>(nodeIsAbsolute);
export const nativeJoin = typed<(...paths: string[]) => string>(nodeJoin);
export const removeEmptyDirectory = typed<(path: string) => void>(nodeRmdirSync);
const writeNew = typed<(path: string, content: string, options: { encoding: "utf8"; flag: "wx"; mode: number }) => void>(nodeWriteFileSync);
export function writeNewTextFile(path: string, content: string): void {
  writeNew(path, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

const chmodSync = typed<(path: string, mode: number) => void>(nodeChmodSync);

/** 收紧文件权限（POSIX 0600）；Windows 上无实际效果，失败静默忽略。 */
export function restrictFilePermissions(path: string): void {
  try {
    chmodSync(path, 0o600);
  } catch {
    // 平台不支持或文件不可用：忽略。
  }
}


/** 原子写入：先写临时文件再 rename，避免崩溃时留下半写入的目标（3.5）。 */
export function writeTextFileAtomic(path: string, content: string, encoding: "utf8"): void {
  const tmp = `${path}.tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  writeNew(tmp, content, { encoding, flag: "wx", mode: 0o600 });
  try {
    renameFileSync(tmp, path);
  } catch (error) {
    // 清理临时文件，避免残留。
    try { removeFile(tmp); } catch { /* 忽略 */ }
    throw error;
  }
}

export const listDirectory = typed<(path: string) => string[]>(nodeReaddirSync);

export const removeFile = typed<(path: string) => void>(nodeUnlinkSync);

/* ---------- 运行环境 ---------- */

export const homeDirectory = typed<() => string>(nodeHomedir);

/** 通过 window 读取 APPDATA，避免审核环境缺少 `process` 类型。 */
export function appDataDirectory(): string {
  const runtime = typed<{ process?: { env?: Record<string, string | undefined> } }>(
    typeof window === "undefined" ? {} : window
  );
  return runtime.process?.env?.APPDATA ?? "";
}

/** 通过 window 读取 LOCALAPPDATA（Windows 本地应用数据），POSIX 下为空。 */
export function localAppDataDirectory(): string {
  const runtime = typed<{ process?: { env?: Record<string, string | undefined> } }>(
    typeof window === "undefined" ? {} : window
  );
  return runtime.process?.env?.LOCALAPPDATA ?? "";
}

/* ---------- 字节与摘要 ---------- */

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((size, chunk) => size + chunk.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function sha256Digest(input: string): Uint8Array {
  const createHash = typed<(algorithm: string) => {
    update(data: string, encoding: "utf8"): { digest(): Uint8Array };
  }>(nodeCreateHash);
  return createHash("sha256").update(input, "utf8").digest();
}

export const constantTimeEqual = typed<(a: Uint8Array, b: Uint8Array) => boolean>(
  nodeTimingSafeEqual
);

/* ---------- HTTP ---------- */

export interface NodeHttpRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress?: string };
  /** 排空未读请求体（鉴权失败时避免 keep-alive 缓冲堆积） */
  resume?(): void;
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
}

export interface NodeHttpResponse {
  writeHead(status: number, headers: Record<string, string>): void;
  end(body?: string): void;
}

export interface NodeHttpServer {
  once(event: "error", listener: (error: unknown) => void): void;
  off(event: "error", listener: (error: unknown) => void): void;
  listen(port: number, host: string, callback: () => void): void;
  close(callback: () => void): void;
  /** Node 18.2+：关闭 keep-alive 长连接，避免 close 被拖住。 */
  closeAllConnections?(): void;
}

export const createHttpServer = typed<(
  listener: (request: NodeHttpRequest, response: NodeHttpResponse) => void
) => NodeHttpServer>(nodeCreateServer);
