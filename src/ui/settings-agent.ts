/** 设置页「智能体」分区：工作模式与访问权限。 */
import { Notice, Setting } from "obsidian";
import { WORK_MODE_LABELS, WORK_MODES, type WorkMode } from "../agent/work-mode";
import { confirmAction } from "./confirm-modal";
import { t, tf } from "../i18n";
import { permissionsForWorkMode, validateFolderInput } from "./settings-pure";
import type { SettingsSectionContext } from "./settings-context";

export function renderAgentSections(ctx: SettingsSectionContext): void {
  // 真正授予权限的设置区必须说明边界：这是工作流约束，不是沙箱。
  ctx.containerEl.createDiv({
    cls: "sd-setup-hint",
    text: t("Sediment 提供的是工作流约束，不是沙箱：拥有本机文件系统权限的进程仍可绕过这些开关，请保持环境可信。"),
  });
  renderWorkModeSection(ctx);
  renderPermissionSection(ctx);
  renderAgentFoldersSection(ctx);
}

function renderWorkModeSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  new Setting(containerEl)
    .setName(t("Agent 工作模式"))
    .setDesc(t("选择只读、草稿、确认后写入或自动执行；「确认后写入」档下 Agent 的写操作会挂起为待审项，在看板「待审写入」中采纳后才落盘。实际权限仍受下方开关约束。"))
    .addDropdown((dropdown) => {
      for (const mode of WORK_MODES) dropdown.addOption(mode, t(WORK_MODE_LABELS[mode]));
      dropdown
        .setValue(settings.agentWorkMode)
        .onChange((value) => {
          const next = value as WorkMode;
          if (next === settings.agentWorkMode) return;
          // 切换档位会静默覆写 5 个权限开关，先说清楚再动手；取消则还原下拉。
          void confirmAction(ctx.app, tf(
            "切换为「{mode}」将重置 5 个权限开关：允许读取、允许新建、允许局部修改、允许全量覆盖、允许删除（删除始终关闭）。是否继续？",
            { mode: t(WORK_MODE_LABELS[next]) }
          )).then((ok) => {
            if (!ok) {
              dropdown.setValue(settings.agentWorkMode);
              return;
            }
            settings.agentWorkMode = next;
            const permissions = permissionsForWorkMode(next);
            settings.agentAllowRead = permissions.read;
            settings.agentAllowCreate = permissions.create;
            settings.agentAllowPatch = permissions.patch;
            settings.agentAllowOverwrite = permissions.overwrite;
            settings.agentAllowDelete = permissions.delete;
            save();
            ctx.rerender();
          });
        });
    });
}

function renderPermissionSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  new Setting(containerEl)
    .setName(t("访问模式"))
    .setDesc(t("allowlist 模式下 Agent 只能访问下方白名单目录。默认全库，但系统目录始终禁止。"))
    .addDropdown((dropdown) =>
      dropdown
        .addOption("allow-all", t("全库可访问（默认）"))
        .addOption("allowlist", t("仅白名单目录"))
        .setValue(settings.agentAccessMode)
        .onChange((value) => {
          settings.agentAccessMode = value as "allow-all" | "allowlist";
          save();
        })
    );

  new Setting(containerEl)
    .setName(t("白名单目录"))
    .setDesc(t("逗号分隔，例如 knowledge,projects,agent-logs。"))
    .addText((text) =>
      text
        .setPlaceholder("knowledge,projects")
        .setValue(settings.agentAllowedFolders)
        .onChange((value) => {
          const result = validateFolderInput(value, true);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.agentAllowedFolders);
            return;
          }
          settings.agentAllowedFolders = result.value;
          save();
        })
    );

  new Setting(containerEl)
    .setName(t("允许读取"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentAllowRead).onChange((value) => {
        settings.agentAllowRead = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("允许新建"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentAllowCreate).onChange((value) => {
        settings.agentAllowCreate = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("允许局部修改"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentAllowPatch).onChange((value) => {
        settings.agentAllowPatch = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("允许全量覆盖"))
    .setDesc(t("默认开启以兼容旧工作流；关闭后 Agent 必须用 patch_note。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentAllowOverwrite).onChange((value) => {
        settings.agentAllowOverwrite = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("修改前存快照"))
    .setDesc(t("覆盖或 Patch 前保存原文，支持变更记录与一键恢复。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.enableAuditSnapshot).onChange((value) => {
        settings.enableAuditSnapshot = value;
        save();
      })
    );
}

function renderAgentFoldersSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  const workLogFolder = new Setting(containerEl)
    .setName(t("Agent 工作日志目录"))
    .setDesc(t("智能体每次工作的沉淀日志，默认按天写入一个文件。"))
    .addText((text) =>
      text
        .setPlaceholder("Sediment/agent-logs")
        .setValue(settings.workLogFolder)
        .onChange((value) => {
          const result = validateFolderInput(value, false);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.workLogFolder);
            return;
          }
          settings.workLogFolder = result.value;
          save();
        })
    );
  workLogFolder.settingEl.setAttribute("data-setting-key", "work-log-folder");

  new Setting(containerEl)
    .setName(t("知识沉淀目录"))
    .setDesc(t("智能体通过 add_knowledge 写入的长期笔记目录。"))
    .addText((text) =>
      text
        .setPlaceholder("Sediment/knowledge")
        .setValue(settings.knowledgeFolder)
        .onChange((value) => {
          const result = validateFolderInput(value, false);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.knowledgeFolder);
            return;
          }
          settings.knowledgeFolder = result.value;
          save();
        })
    );

  const knowledgeCategories = new Setting(containerEl)
    .setName(t("知识库分类"))
    .setDesc(t("逗号分隔，智能体沉淀笔记时会按分类建子目录。"))
    .addText((text) =>
      text
        .setPlaceholder(t("技术,项目,方法,灵感,复盘"))
        .setValue(settings.knowledgeCategories)
        .onChange((value) => {
          const result = validateFolderInput(value, true);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.knowledgeCategories);
            return;
          }
          settings.knowledgeCategories = result.value;
          save();
          ctx.plugin.refreshViews();
        })
    );
  knowledgeCategories.settingEl.setAttribute("data-setting-key", "knowledge-categories");

  new Setting(containerEl)
    .setName(t("Agent 禁止访问的文件夹"))
    .setDesc(t("逗号分隔；这些目录对 Agent 的读写和搜索全部隐藏。"))
    .addText((text) =>
      text
        .setPlaceholder(t("例如：财务,私人日记"))
        .setValue(settings.deniedFolders)
        .onChange((value) => {
          const result = validateFolderInput(value, true);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.deniedFolders);
            return;
          }
          settings.deniedFolders = result.value;
          save();
        })
    );

  const deniedTags = new Setting(containerEl)
    .setName(t("Agent 禁止访问的标签"))
    .setDesc(t("逗号分隔；带这些标签的笔记对 Agent 不可读写。"))
    .addText((text) =>
      text
        .setPlaceholder(t("例如：私密,密码"))
        .setValue(settings.deniedTags)
        .onChange((value) => {
          settings.deniedTags = value;
          save();
          // 索引在收紧标签前可能已建好：失效重建，避免禁访笔记残留在向量里。
          ctx.plugin.semantic.invalidate();
        })
    );
  deniedTags.settingEl.setAttribute("data-setting-key", "denied-tags");
}
