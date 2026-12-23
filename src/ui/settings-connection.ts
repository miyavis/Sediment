import { enabled } from "../modules";
/** 设置页「连接」分区：本地 Agent API、令牌与实验性接入。 */
import { Notice, Setting } from "obsidian";
import { generateToken } from "../agent/api";
import { hasAgentsGuide, installAgentsGuide } from "../features/agents-guide";
import { t, tf } from "../i18n";
import { confirmAction } from "./confirm-modal";
import { parsePort } from "./settings-pure";
import type { SettingsSectionContext } from "./settings-context";

export function renderConnectionSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  new Setting(containerEl)
    .setName(t("启用本地 Agent API"))
    .setDesc(t("只监听 127.0.0.1，供 MCP 桥接和本地脚本调用个人知识库。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentServerEnabled).onChange((value) => {
        settings.agentServerEnabled = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("端口"))
    .setDesc(t("默认 27123，修改后服务会自动重启。"))
    .addText((text) => {
      const errorEl = text.inputEl.parentElement?.createDiv({ cls: "sd-field-error" });
      const setInvalid = (message: string): void => {
        text.inputEl.addClass("is-invalid");
        text.inputEl.setAttribute("aria-invalid", "true");
        errorEl?.setText(message);
      };
      const clearInvalid = (): void => {
        text.inputEl.removeClass("is-invalid");
        text.inputEl.removeAttribute("aria-invalid");
        errorEl?.setText("");
      };
      text
        .setPlaceholder("27123")
        .setValue(String(settings.agentServerPort))
        .onChange((value) => {
          const port = parsePort(value);
          if (port === null) {
            // 不写回非法值，避免服务按 0/NaN 端口重启。
            setInvalid(t("端口需为 1–65535 的整数"));
            return;
          }
          clearInvalid();
          settings.agentServerPort = port;
          save();
        });
      // 失焦时把非法输入恢复为当前生效端口，避免输入框显示的值与实际配置不一致。
      text.inputEl.addEventListener("blur", () => {
        if (parsePort(text.inputEl.value) === null) {
          text.setValue(String(settings.agentServerPort));
          clearInvalid();
        }
      });
    });

  let tokenRevealed = false;
  const tokenSetting = new Setting(containerEl)
    .setName(t("访问令牌"))
    .setDesc(t("HTTP 请求与 MCP 桥接都必须携带此令牌。令牌等同密码：一键配置会明文写入客户端配置（Windows 无法收紧文件权限），但一键备份与恢复副本不含令牌。"));
  tokenSetting.addText((text) => {
    text.inputEl.type = "password";
    text
      .setPlaceholder(t("点击右侧按钮生成"))
      .setValue(settings.agentServerToken)
      .onChange((value) => {
        const token = value.trim();
        if (!token) {
          // 插件启动时会把空令牌自动重新生成（main.ts），清空并不能关闭鉴权，所以这里不落盘。
          text.inputEl.addClass("is-invalid");
          text.inputEl.setAttribute("aria-invalid", "true");
          return;
        }
        text.inputEl.removeClass("is-invalid");
        text.inputEl.removeAttribute("aria-invalid");
        settings.agentServerToken = token;
        save();
      });
    text.inputEl.addEventListener("blur", () => {
      if (settings.agentServerToken) {
        text.setValue(settings.agentServerToken);
        text.inputEl.removeClass("is-invalid");
        text.inputEl.removeAttribute("aria-invalid");
      }
    });
    tokenSetting.addButton((button) =>
      button
        .setButtonText(t("显示"))
        .onClick(() => {
          tokenRevealed = !tokenRevealed;
          text.inputEl.type = tokenRevealed ? "text" : "password";
          button.setButtonText(tokenRevealed ? t("隐藏") : t("显示"));
        })
    );
  });

  new Setting(containerEl)
    .setName(t("重新生成令牌"))
    .setDesc(t("泄露或遗忘时点击，旧令牌立即失效，已配置的客户端需要更新。"))
    .addButton((button) =>
      button.setButtonText(t("生成新令牌")).onClick(async () => {
        const ok = await confirmAction(
          ctx.app,
          t("生成新令牌后旧令牌立即失效，已连接的客户端会写入失败。确认继续？"),
          t("生成新令牌")
        );
        if (!ok) return;
        settings.agentServerToken = generateToken();
        save();
        ctx.rerender();
      })
    );

  const agentsGuideSetting = new Setting(containerEl)
    .setName(t("安装 AGENTS.md 规则"))
    .setDesc(t("在库根写入 AGENTS.md，告诉编码智能体一律走 MCP 写入。"));
  agentsGuideSetting.addButton((button) =>
    button.setButtonText(t("一键安装")).setDisabled(hasAgentsGuide(ctx.app.vault)).onClick(async () => {
      try {
        const result = await installAgentsGuide(ctx.app.vault);
        new Notice(result.status === "created" ? t("已在库根创建 AGENTS.md") : t("库根已有 AGENTS.md，未覆盖"));
        ctx.rerender();
      } catch (error) {
        new Notice(`${t("AGENTS.md 安装失败")}: ${error instanceof Error ? error.message : String(error)}`);
      }
    })
  );
  if (hasAgentsGuide(ctx.app.vault)) {
    agentsGuideSetting.addButton((button) =>
      button.setButtonText(t("更新规则")).setCta().onClick(async () => {
        try {
          const result = await installAgentsGuide(ctx.app.vault, true);
          new Notice(
            result.backupPath
              ? tf("AGENTS.md 已更新，原文件已备份为 {name}", { name: result.backupPath })
              : t("AGENTS.md 更新失败")
          );
        } catch (error) {
          new Notice(`${t("AGENTS.md 更新失败")}: ${error instanceof Error ? error.message : String(error)}`);
        }
      })
    );
  }

  new Setting(containerEl)
    .setName(t("启用文件桥（实验）"))
    .setDesc(
      t(
        "非 MCP 智能体可把 write_note / patch_note / add_knowledge 提案放进插件目录 bridge/proposals/，在「审核」页预览后采纳或驳回；结果写到 bridge/decisions/。默认关闭，提案不会自动落盘。"
      )
    )
    .addToggle((toggle) =>
      toggle.setValue(settings.fileBridgeEnabled).onChange((value) => {
        settings.fileBridgeEnabled = value;
        save();
      })
    );

  if (enabled(settings, "memo")) new Setting(containerEl)
    .setName(t("允许外部协议写入速记"))
    .setDesc(t("允许网页通过 obsidian://sediment?action=memo&text= 写入，默认关闭；开启后单条最多 2000 字。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.enableProtocolMemo).onChange((value) => {
        settings.enableProtocolMemo = value;
        save();
      })
    );
}
