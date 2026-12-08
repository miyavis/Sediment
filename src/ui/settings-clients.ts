/** 设置页「客户端」分区：自动探测与 MCP 一键配置。 */
import { Notice, Setting } from "obsidian";
import { allAgentCandidates, configureAgent, configSnippet, detectAgents, isAgentConfigured } from "../agent/setup";
import { uninstallMcp } from "../features/uninstall";
import { t, tf } from "../i18n";
import { confirmAction } from "./confirm-modal";
import { McpUninstallModal } from "./mcp-uninstall-modal";
import type { SettingsSectionContext } from "./settings-context";

/** 配置成功提示：文案依赖 i18n，留在渲染模块内，避免混进纯函数文件。 */
function agentConfiguredMessage(name: string): string {
  return `${name} ${t("配置已写入，重启客户端后生效")}`;
}

export function renderClientsSection(ctx: SettingsSectionContext): void {
  const { containerEl } = ctx;
  let selectedSnippetId = "opencode";
  const hint = containerEl.createDiv({ cls: "sd-setup-hint" });
  hint.setText(
    t("自动探测本机已安装的智能体，勾选后一键写入 MCP 配置。写入前会备份原文件，重启客户端即可生效。")
  );
  const detected = new Set(detectAgents().map((a) => a.id));
  const all = allAgentCandidates();
  const renderAgentRow = (host: HTMLElement, agent: typeof all[number]): void => {
    const configured = isAgentConfigured(agent);
    new Setting(host)
      .setName(`${agent.name}${configured ? ` · ${t("已配置")}` : ""}`)
      .setDesc(agent.configPath)
      .addButton((button) =>
        button.setButtonText(configured ? t("重新写入") : t("一键配置")).onClick(async () => {
          try {
            configureAgent(ctx.plugin, agent);
            new Notice(agentConfiguredMessage(agent.name));
            // 一键配置后若本地 API 未启用，自动打开并保存——避免 MCP 客户端连不上（C3）。
            if (!ctx.plugin.store.settings.agentServerEnabled) {
              ctx.plugin.store.settings.agentServerEnabled = true;
              try {
                await ctx.plugin.saveSettings();
                new Notice(t("已自动启用本地 API，MCP 客户端现在可以连接"));
              } catch (error) {
                // 保存失败时服务不会被 applySettings 启动：不能提示"现在可以连接"。
                ctx.plugin.store.settings.agentServerEnabled = false;
                new Notice(`${t("保存设置失败")}: ${error instanceof Error ? error.message : String(error)}`);
              }
            }
            ctx.rerender();
          } catch (error) {
            new Notice(`${t("配置失败")}: ${error instanceof Error ? error.message : String(error)}`);
          }
        })
      )
      .addButton((button) => {
        button.setButtonText(t("卸载"));
        button.setDisabled(!configured);
        button.onClick(async () => {
          const ok = await confirmAction(
            ctx.app,
            tf("从 {name} 移除 Sediment MCP 配置？不影响笔记与统计数据。", { name: agent.name }),
            t("移除配置")
          );
          if (!ok) return;
          const result = uninstallMcp(ctx.plugin, [agent.id], false);
          new Notice(
            result.failures.length > 0
              ? `${t("卸载失败")}: ${result.failures.join("；")}`
              : `${agent.name} ${t("MCP 配置已移除，重启客户端后生效")}`
          );
          ctx.rerender();
        });
      });
  };

  // 已检测到的客户端优先展示
  for (const agent of all.filter((a) => detected.has(a.id))) renderAgentRow(containerEl, agent);

  // 未检测到的默认折叠：始终展示支持范围，避免用户以为只支持已有的那几个
  const undetected = all.filter((a) => !detected.has(a.id));
  if (undetected.length > 0) {
    const details = containerEl.createEl("details", { cls: "sd-agents-undetected" });
    details.createEl("summary", {
      text: tf("未检测到 {n} 个受支持的客户端（点击展开）", { n: undetected.length }),
    });
    for (const agent of undetected) {
      const row = details.createDiv({ cls: "sd-agent-undetected" });
      row.createSpan({ text: `${agent.name} · ${t("未检测到配置文件")}` });
      row.createSpan({ cls: "sd-agent-undetected-hint", text: agent.configPath });
    }
  }
  new Setting(containerEl)
    .setName(t("一键卸载 MCP 接入"))
    .setDesc(t("选择要移除的客户端配置和桥接脚本；不会删除笔记或统计数据。"))
    .addButton((button) =>
      button.setButtonText(t("打开卸载向导")).onClick(() => new McpUninstallModal(ctx.plugin).open())
    );

  new Setting(containerEl)
    .setName(t("复制配置 JSON"))
    .setDesc(t("按客户端输出对应格式（OpenCode 为 mcp 布局，Codex/Hermes 为 TOML/YAML）。"))
    .addDropdown((dropdown) => {
      for (const agent of all) dropdown.addOption(agent.id, agent.name);
      dropdown.setValue("opencode");
      dropdown.onChange((value) => {
        selectedSnippetId = value;
      });
    })
    .addButton((button) =>
      button.setButtonText(t("复制")).onClick(() => {
        // 生成配置或写剪贴板都可能同步抛错：包住整体，失败时给出可操作的提示。
        try {
          void navigator.clipboard
            .writeText(configSnippet(ctx.plugin, selectedSnippetId))
            .then(() => new Notice(t("配置已复制")))
            .catch(() => new Notice(t("复制失败，请手动选择文本")));
        } catch {
          new Notice(t("复制失败，请手动选择文本"));
        }
      })
    );
}
