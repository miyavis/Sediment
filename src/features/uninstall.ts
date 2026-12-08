import type { SedimentPlugin } from "../main";
import { fileExists, readTextFile, removePath, restrictFilePermissions, writeTextFile } from "../utils/node";
import { vaultGetFullPath } from "../utils/vault";
import { detectAgents, isAgentConfigured, redactConfigBackup, type AgentTarget } from "../agent/setup";
import { removeTomlServer, removeYamlServer } from "../agent/config-formats";
import { t, tf } from "../i18n";

function readJson(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // JSONC（带注释的 OpenCode 配置）：去掉行注释与块注释后再试一次。
    try {
      const stripped = raw.replace(/^\s*\/\/.*$/gm, "").replace(/^\s*\/\*[\s\S]*?\*\//gm, "");
      return JSON.parse(stripped) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

export interface McpInstallation {
  id: string;
  label: string;
  configPath: string;
  rootKey: AgentTarget["rootKey"];
  configured: boolean;
}

/** 探测哪些客户端配置里写了 sediment MCP，以及桥接脚本是否存在。 */
export function listMcpInstallations(plugin: SedimentPlugin): {
  clients: McpInstallation[];
  bridgePath: string;
  bridgeExists: boolean;
} {
  const bridgePath =
    vaultGetFullPath(plugin.app.vault, `${plugin.app.vault.configDir}/plugins/sediment/mcp-server/index.mjs`) ?? "";
  const clients: McpInstallation[] = [];
  for (const target of detectAgents()) {
    const configured = isAgentConfigured(target);
    clients.push({
      id: target.id,
      label: target.name,
      configPath: target.configPath,
      rootKey: target.rootKey,
      configured,
    });
  }
  return { clients, bridgePath, bridgeExists: Boolean(bridgePath && fileExists(bridgePath)) };
}

/** 从选中的客户端配置中移除 sediment 条目；写前备份为 .bak。 */
function removeFromClient(target: AgentTarget): boolean {
  if (!fileExists(target.configPath)) return false;
  const raw = readTextFile(target.configPath, "utf8");
  if (target.format === "toml") {
    const updated = removeTomlServer(raw, "sediment");
    if (updated === raw) return false;
    writeTextFile(`${target.configPath}.bak`, redactConfigBackup(raw), "utf8");
    restrictFilePermissions(`${target.configPath}.bak`);
    writeTextFile(target.configPath, updated, "utf8");
    return true;
  }
  if (target.format === "yaml") {
    const updated = removeYamlServer(raw, "sediment");
    if (updated === raw) return false;
    writeTextFile(`${target.configPath}.bak`, redactConfigBackup(raw), "utf8");
    restrictFilePermissions(`${target.configPath}.bak`);
    writeTextFile(target.configPath, updated, "utf8");
    return true;
  }
  const data = readJson(raw);
  // 配置存在且标记为已配置、却无法解析时不能静默跳过，否则用户以为已卸载。
  if (!data) throw new Error(t("配置文件无法解析，请手动移除 sediment 条目"));
  const root = (data[target.rootKey] ?? {}) as Record<string, unknown>;
  const servers = (root.servers ?? {}) as Record<string, unknown>;
  if (!root.sediment && !servers.sediment) return false;
  delete root.sediment;
  if (servers.sediment) {
    delete servers.sediment;
    if (Object.keys(servers).length === 0) delete root.servers;
    else root.servers = servers;
  }
  data[target.rootKey] = root;
  writeTextFile(`${target.configPath}.bak`, redactConfigBackup(raw), "utf8");
  restrictFilePermissions(`${target.configPath}.bak`);
  writeTextFile(target.configPath, JSON.stringify(data, null, 2), "utf8");
  return true;
}

/** 一键卸载：移除客户端配置与桥接脚本，不触碰任何笔记或统计数据。 */
export function uninstallMcp(
  plugin: SedimentPlugin,
  selectedClientIds: string[],
  removeBridge: boolean
): { clients: number; bridge: boolean; failures: string[] } {
  const failures: string[] = [];
  let clients = 0;
  let bridge = false;

  const state = listMcpInstallations(plugin);
  for (const target of detectAgents()) {
    if (!selectedClientIds.includes(target.id)) continue;
    try {
      if (removeFromClient(target)) clients += 1;
    } catch (error) {
      failures.push(tf("{name}：{detail}", { name: target.name, detail: error instanceof Error ? error.message : String(error) }));
    }
  }

  if (removeBridge && state.bridgePath) {
    try {
      const sep = Math.max(state.bridgePath.lastIndexOf("/"), state.bridgePath.lastIndexOf("\\"));
      removePath(state.bridgePath, { recursive: true, force: true });
      // 无分隔符时 slice(0, -1) 会指向错误路径，宁可不删父目录。
      if (sep > 0) removePath(state.bridgePath.slice(0, sep), { recursive: true, force: true });
      bridge = true;
    } catch (error) {
      failures.push(tf("桥接脚本：{detail}", { detail: error instanceof Error ? error.message : String(error) }));
    }
  }
  return { clients, bridge, failures };
}
