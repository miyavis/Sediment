import type { SedimentPlugin } from "../main";
import {
  appDataDirectory,
  localAppDataDirectory,
  homeDirectory,
  readTextFile,
  restrictFilePermissions,
  writeTextFileAtomic,
} from "../utils/node";
import { checkedClientFile, ordinaryFileInfo, ownedVaultPath } from "../utils/filesystem-scope";
import { nativeIsAbsolute, nativeRelative } from "../utils/node";
import { BRIDGE_SOURCE } from "./bridge-source";
import {
  hasTomlServer,
  hasYamlServer,
  upsertTomlServer,
  upsertYamlServer,
  type ConfigFormat,
} from "./config-formats";

export interface AgentTarget {
  id: string;
  name: string;
  configPath: string;
  /** OpenCode 用 mcp.environment，其它客户端多用 mcpServers.env */
  rootKey: "mcp" | "mcpServers" | "servers" | "mcp_servers";
  envKey: "environment" | "env";
  /** 配置文件格式，默认 JSON；Codex 用 TOML，Hermes 用 YAML */
  format?: ConfigFormat;
}

/**
 * 判定 OpenCode 配置布局：
 * 1. 直挂的 type/command 数组条目 → v1（v1 格式是两版都接受的公共分母，混合配置优先保 v1）；
 * 2. 已有 mcp.servers → v2。
 * 3. 形状无线索（含 Claude 风格残留）时默认 v2；可注入 probe 供调用方按需覆盖。
 * 依据官方迁移文档：v1 直挂 mcp.<name>（enabled/数字 timeout），v2 归入 mcp.servers（disabled/对象 timeout），V2 兼容 V1 条目。
 * 不执行本机命令探测版本：避免插件获得 shell 执行能力，新装客户端按当前 v2 布局写入。
 */
export function detectOpenCodeLayout(data: Record<string, unknown>, probe?: () => number | undefined): "v1" | "v2" {
  const mcp = (data.mcp ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(mcp)) {
    if (key === "servers" || key === "timeout") continue;
    const entry = value as { type?: unknown; command?: unknown } | null;
    if (entry && typeof entry === "object" && (entry.type === "local" || entry.type === "remote" || Array.isArray(entry.command))) {
      return "v1";
    }
  }
  if (mcp.servers && typeof mcp.servers === "object") return "v2";
  return probe?.() === 1 ? "v1" : "v2";
}

/** 候选客户端清单（纯函数，便于测试）。路径均对照各客户端官方文档核实。 */
export function agentCandidates(home: string, appdata: string, localappdata = ""): AgentTarget[] {
  return [
    { id: "opencode", name: "OpenCode", configPath: `${home}/.config/opencode/opencode.jsonc`, rootKey: "mcp", envKey: "environment" },
    { id: "qoder", name: "Qoder", configPath: `${home}/.qoder/settings.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "qoder-cn", name: "Qoder CN", configPath: `${home}/.qoder-cn/settings.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "claude-desktop", name: "Claude Desktop", configPath: `${appdata}/Claude/claude_desktop_config.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "cursor", name: "Cursor", configPath: `${home}/.cursor/mcp.json`, rootKey: "mcpServers", envKey: "env" },
    // Cline CLI 与 IDE 扩展的配置文件名/位置不同，均非 ~/.cline/mcp_settings.json。
    { id: "cline", name: "Cline CLI", configPath: `${home}/.cline/data/settings/cline_mcp_settings.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "cline-ide", name: "Cline (VS Code)", configPath: `${appdata}/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "gemini", name: "Gemini CLI", configPath: `${home}/.gemini/settings.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "windsurf", name: "Windsurf", configPath: `${home}/.codeium/windsurf/mcp_config.json`, rootKey: "mcpServers", envKey: "env" },
    { id: "windsurf-next", name: "Windsurf Next", configPath: `${home}/.codeium/windsurf-next/mcp_config.json`, rootKey: "mcpServers", envKey: "env" },
    // 以下为非 JSON 客户端：格式在 format 字段标注，读写走 config-formats 适配。
    { id: "claude-code", name: "Claude Code", configPath: `${home}/.claude.json`, rootKey: "mcpServers", envKey: "env", format: "json" },
    { id: "codex", name: "OpenAI Codex", configPath: `${home}/.codex/config.toml`, rootKey: "mcp_servers", envKey: "env", format: "toml" },
    // Hermes 在 Windows 用 %LOCALAPPDATA%\hermes\（非 Roaming），POSIX 用 ~/.hermes/。
    { id: "hermes", name: "Hermes Agent", configPath: localappdata ? `${localappdata}/hermes/config.yaml` : `${home}/.hermes/config.yaml`, rootKey: "mcp_servers", envKey: "env", format: "yaml" },
    { id: "vscode", name: "VS Code / Copilot", configPath: `${appdata}/Code/User/mcp.json`, rootKey: "servers", envKey: "env", format: "json" },
  ];
}

/** 全部受支持的客户端候选（供设置页展示，含未检测到的）。参数可选，便于测试注入路径。 */
export function allAgentCandidates(
  home = homeDirectory(),
  appdata = appDataDirectory(),
  localappdata = localAppDataDirectory()
): AgentTarget[] {
  // Empty APPDATA is not an authorization to probe root-level paths on POSIX.
  return agentCandidates(home, appdata, localappdata).filter(target =>
    target.configPath.startsWith(home + "/") && Boolean(home) ||
    Boolean(appdata) && target.configPath.startsWith(appdata + "/") ||
    Boolean(localappdata) && target.configPath.startsWith(localappdata + "/")
  );
}

/** 探测本机已存在配置文件的智能体客户端。 */
export function detectAgents(): AgentTarget[] {
  return allAgentCandidates().filter(target => {
    try { return Boolean(ordinaryFileInfo(checkedClientFile(target.configPath))); }
    catch { return false; }
  });
}

/**
 * 客户端配置备份（.bak）里不保留令牌：备份是普通文件，Windows 下 chmod 600 无效。
 * 覆盖 JSON / TOML / YAML 三种写法；真实配置仍保留明文令牌以便 MCP 连接。
 */
export function redactConfigBackup(raw: string): string {
  return String(raw ?? "")
    .replace(/("?SEDIMENT_TOKEN"?\s*[:=]\s*)(["'])([^"']*)\2/g, "$1$2[REDACTED]$2")
    .replace(/(SEDIMENT_TOKEN\s*[:=]\s*)([^\s"',}\]]+)/g, "$1[REDACTED]");
}

function stripComments(raw: string): string {
  return raw.replace(/^\s*\/\/.*$/gm, "").replace(/^\s*\/\*[\s\S]*?\*\//gm, "");
}

function readJson(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    try {
      return JSON.parse(stripComments(raw)) as Record<string, unknown>;
    } catch {
      // 手写 JSONC 的尾逗号、截断写入等都会走到这里：给出可操作提示而不是裸 SyntaxError。
      throw new Error("客户端配置不是有效 JSON，请先手动修复该文件（常见原因是注释、尾逗号或写入被截断）");
    }
  }
}

/** Match the entire target against the installed-client allowlist, not a
 * caller-supplied arbitrary path. The optional list is a test injection seam. */
export function requireClientTarget(target: AgentTarget, allowed = allAgentCandidates()): string {
  if (!allowed.some(candidate => candidate.id === target.id &&
    candidate.configPath === target.configPath && candidate.rootKey === target.rootKey &&
    candidate.envKey === target.envKey && candidate.format === target.format)) {
    throw new Error("Client configuration path not in the supported allowlist");
  }
  return checkedClientFile(target.configPath);
}

/** 该客户端是否已经写入过 Sediment 配置（OpenCode 兼容 v1 直挂与 v2 servers 两个位置）。 */
export function isAgentConfigured(target: AgentTarget, allowed = allAgentCandidates()): boolean {
  let raw: string;
  try {
    const file = requireClientTarget(target, allowed);
    if (!ordinaryFileInfo(file)) return false;
    raw = readTextFile(file, "utf8");
  } catch { return false; }
  if (target.format === "toml") return hasTomlServer(raw, "sediment");
  if (target.format === "yaml") return hasYamlServer(raw, "sediment");
  try {
    const data = readJson(raw);
    const root = (data[target.rootKey] ?? {}) as Record<string, unknown>;
    if (target.rootKey === "mcp") {
      const servers = (root.servers ?? {}) as Record<string, unknown>;
      return Boolean(root.sediment || servers.sediment);
    }
    return Boolean(root.sediment);
  } catch {
    return false;
  }
}

/** 优先复用配置里已有的桥接路径，否则找插件目录；库内副本始终与嵌入源码保持同步。 */
export function resolveBridgePath(plugin: SedimentPlugin, target?: AgentTarget, allowed = allAgentCandidates()): string {
  const safeConfig = target ? requireClientTarget(target, allowed) : undefined;
  // The only bridge the plugin may create/refresh is its own vault file.
  const syncVaultBridge = (): string => {
    try {
      const file = ownedVaultPath(plugin.app.vault, "mcp-server", "index.mjs", true);
      if (ordinaryFileInfo(file) && readTextFile(file, "utf8") === BRIDGE_SOURCE) return file;
      writeTextFileAtomic(file, BRIDGE_SOURCE, "utf8");
      return ownedVaultPath(plugin.app.vault, "mcp-server", "index.mjs") === file ? file : "";
    } catch { return ""; }
  };
  if (target && safeConfig) {
    try {
      const data = readJson(readTextFile(safeConfig, "utf8"));
      const root = (data[target.rootKey] ?? {}) as Record<string, unknown>;
      const servers = (root.servers ?? {}) as Record<string, unknown>;
      // OpenCode 条目可能在 v1 直挂或 v2 servers 位置；路径在 args（Claude 风格）或 command 数组里。
      const entries = [root.sediment, servers.sediment].filter(Boolean) as Array<{ args?: string[]; command?: unknown }>;
      for (const entry of entries) {
        const command = Array.isArray(entry.command) ? entry.command.filter((x): x is string => typeof x === "string") : [];
        const candidates = [...(entry.args ?? []), ...command];
        for (const existing of candidates) {
          if (!existing.endsWith("index.mjs") || !nativeIsAbsolute(existing)) continue;
          let owned = "";
          try { owned = ownedVaultPath(plugin.app.vault, "mcp-server", "index.mjs"); } catch { return ""; }
          if (nativeRelative(owned, existing) === "") return syncVaultBridge();
          // Existing user-configured external bridge is never read, rewritten or removed.
          // Only confirm regular-file metadata; no arbitrary discovery.
          try { if (ordinaryFileInfo(checkedClientFile(existing))) return existing; } catch { /* use owned bridge */ }
        }
      }
    } catch {
      // 沿用默认探测
    }
  }
  return syncVaultBridge();
}

function buildEntry(plugin: SedimentPlugin, target: AgentTarget, bridge: string): Record<string, unknown> {
  const url = `http://127.0.0.1:${plugin.store.settings.agentServerPort}`;
  const entry: Record<string, unknown> = {
    command: "node",
    args: [bridge],
    [target.envKey]: {
      SEDIMENT_URL: url,
      SEDIMENT_TOKEN: plugin.store.settings.agentServerToken,
      AGENT_NAME: target.id,
    },
  };
  // Cline 的 timeout 按秒计，写毫秒值会被误读；其余客户端忽略或按毫秒解释，统一 60000。
  if (!target.id.startsWith("cline")) entry.timeout = 60000;
  return entry;
}

/** OpenCode 专用条目：type:local + command 数组；v1 直挂（enabled/数字 timeout），v2 归入 servers（对象 timeout）。 */
function buildOpenCodeEntry(plugin: SedimentPlugin, target: AgentTarget, bridge: string, layout: "v1" | "v2"): Record<string, unknown> {
  const environment = {
    SEDIMENT_URL: `http://127.0.0.1:${plugin.store.settings.agentServerPort}`,
    SEDIMENT_TOKEN: plugin.store.settings.agentServerToken,
    AGENT_NAME: target.id,
  };
  if (layout === "v1") {
    return { type: "local", command: ["node", bridge], environment, enabled: true, timeout: 60000 };
  }
  return { type: "local", command: ["node", bridge], environment, timeout: { startup: 60000 } };
}

/** 返回可复制的 JSON 片段（OpenCode 按本机版本输出 v1/v2 原生结构）。 */
export function configSnippet(plugin: SedimentPlugin, id = "opencode"): string {
  const isOpenCode = id === "opencode";
  const format: ConfigFormat = id === "codex" ? "toml" : id === "hermes" ? "yaml" : "json";
  const target: AgentTarget = {
    id,
    name: id,
    configPath: "",
    rootKey: isOpenCode ? "mcp" : id === "codex" || id === "hermes" ? "mcp_servers" : id === "vscode" ? "servers" : "mcpServers",
    envKey: isOpenCode ? "environment" : "env",
    format,
  };
  const bridge = resolveBridgePath(plugin);
  if (format === "toml" || format === "yaml") {
    const entry = buildEntry(plugin, target, bridge);
    const env = entry[target.envKey] as Record<string, string>;
    const mcpEntry = { command: String(entry.command), args: entry.args as string[], env };
    return format === "toml"
      ? upsertTomlServer("", "sediment", mcpEntry)
      : upsertYamlServer("", "sediment", mcpEntry);
  }
  if (isOpenCode) {
    const layout = detectOpenCodeLayout({});
    const entry = buildOpenCodeEntry(plugin, target, bridge, layout);
    const mcp = layout === "v2" ? { servers: { sediment: entry } } : { sediment: entry };
    return JSON.stringify({ mcp }, null, 2);
  }
  return JSON.stringify({ [target.rootKey]: { sediment: buildEntry(plugin, target, bridge) } }, null, 2);
}

/** 把 Sediment MCP 配置合并进目标客户端配置，写入前备份。OpenCode 按检测到的 v1/v2 布局写入并清理另一位置的旧条目。 */
export function configureAgent(plugin: SedimentPlugin, target: AgentTarget, allowed = allAgentCandidates()): void {
  const configPath = requireClientTarget(target, allowed);
  const backupPath = checkedClientFile(configPath + ".bak");
  const bridge = resolveBridgePath(plugin, target, allowed);
  if (!bridge) throw new Error("找不到 mcp-server/index.mjs，无法配置");
  // 客户端刚安装/从未写过配置时文件不存在：按空配置处理，而不是把 ENOENT 抛给用户。
  const configExists = Boolean(ordinaryFileInfo(configPath));
  const raw = configExists ? readTextFile(configPath, "utf8") : "";

  // TOML / YAML：走格式适配层，只替换目标条目。
  if (target.format === "toml" || target.format === "yaml") {
    const entry = buildEntry(plugin, target, bridge);
    const env = entry[target.envKey] as Record<string, string>;
    const mcpEntry = { command: String(entry.command), args: entry.args as string[], env };
    const updated = target.format === "toml"
      ? upsertTomlServer(raw, "sediment", mcpEntry)
      : upsertYamlServer(raw, "sediment", mcpEntry);
    if (configExists) {
      writeTextFileAtomic(backupPath, redactConfigBackup(raw), "utf8");
      restrictFilePermissions(backupPath);
    }
    writeTextFileAtomic(checkedClientFile(configPath), updated, "utf8");
    restrictFilePermissions(configPath);
    // 回读校验：确认 sediment 条目确实写入（3.5）。
    if (!readTextFile(configPath, "utf8").includes("sediment")) {
      throw new Error("配置写入校验失败：未找到 sediment 条目");
    }
    return;
  }

  const data = raw.trim() ? readJson(raw) : {};
  if (target.rootKey === "mcp") {
    const layout = detectOpenCodeLayout(data);
    const mcp = (data.mcp ?? {}) as Record<string, unknown>;
    const entry = buildOpenCodeEntry(plugin, target, bridge, layout);
    if (layout === "v2") {
      const servers = (mcp.servers ?? {}) as Record<string, unknown>;
      servers.sediment = entry;
      mcp.servers = servers;
      delete mcp.sediment;
    } else {
      mcp.sediment = entry;
      const servers = (mcp.servers ?? {}) as Record<string, unknown>;
      delete servers.sediment;
      // 清空的 servers 键移除，避免 v1 把它误读为服务器条目。
      if (Object.keys(servers).length === 0) delete mcp.servers;
      else mcp.servers = servers;
    }
    data.mcp = mcp;
  } else {
    const root = (data[target.rootKey] ?? {}) as Record<string, unknown>;
    root.sediment = buildEntry(plugin, target, bridge);
    data[target.rootKey] = root;
  }
  if (configExists) {
    writeTextFileAtomic(backupPath, redactConfigBackup(raw), "utf8");
    restrictFilePermissions(backupPath);
  }
  writeTextFileAtomic(checkedClientFile(configPath), JSON.stringify(data, null, 2), "utf8");
  restrictFilePermissions(configPath);
  // 回读校验：JSON 可解析且 sediment 条目存在（3.5）。
  let written: Record<string, unknown>;
  try {
    written = JSON.parse(readTextFile(configPath, "utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("配置写入校验失败：回读内容不是有效 JSON");
  }
  const root = (written[target.rootKey] ?? {}) as Record<string, unknown>;
  if (!root.sediment && !(root.servers && (root.servers as Record<string, unknown>).sediment)) {
    throw new Error("配置写入校验失败：未找到 sediment 条目");
  }
}
