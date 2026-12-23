import { enabled } from "../modules";
/** 设置页「智能体」分区：工作模式与访问权限。 */
import { Notice, Setting } from "obsidian";
import {
  WORK_MODE_LABELS,
  WORK_MODES,
  type WorkMode,
  type WorkModePermissions,
} from "../agent/work-mode";
import { confirmAction } from "./confirm-modal";
import { t, tf } from "../i18n";
import { permissionsForWorkMode, validateFolderInput } from "./settings-pure";
import type { SettingsSectionContext } from "./settings-context";

export interface WorkModeSwitchToggle {
  key: "agentAllowRead" | "agentAllowCreate" | "agentAllowPatch";
  permission: keyof WorkModePermissions;
  label: string;
}

/**
 * 切换工作模式时会被覆写的权限开关：只覆盖读写/新建/局部修改，
 * 既是赋值清单也是确认文案的唯一来源。
 * 「允许全量覆盖」必须由用户显式开启，切换档位不得改写它；
 * 「允许删除」在设置页没有开关且恒为关闭，故也不列入。
 */
export const WORK_MODE_SWITCH_TOGGLES: readonly WorkModeSwitchToggle[] = [
  { key: "agentAllowRead", permission: "read", label: "允许读取" },
  { key: "agentAllowCreate", permission: "create", label: "允许新建" },
  { key: "agentAllowPatch", permission: "patch", label: "允许局部修改" },
];

/** 各档位的真实行为说明：档位名容易误读，说明必须写清落盘与修改边界。 */
const WORK_MODE_DESCRIPTIONS: Record<WorkMode, string> = {
  readonly: "只读：只能读取，不会新建或修改任何笔记。",
  draft: "仅新建：可读可新建，不修改已有笔记，写入直接落盘。",
  confirm: "确认后写入：写操作先挂起为待审项，在看板「待审写入」中采纳后才落盘。",
  auto: "自动执行：写操作直接落盘，不再挂起待审。",
};

export function workModeDescription(mode: WorkMode): string {
  return t(WORK_MODE_DESCRIPTIONS[mode] ?? WORK_MODE_DESCRIPTIONS.readonly);
}

/** 切换确认文案：开关清单按 WORK_MODE_SWITCH_TOGGLES 生成，并说明覆盖开关与删除不由切换改写。 */
export function workModeSwitchConfirmText(mode: WorkMode): string {
  const switches = WORK_MODE_SWITCH_TOGGLES.map((toggle) => t(toggle.label)).join("、");
  return tf(
    "切换为「{mode}」将重置 {n} 个权限开关：{switches}（删除始终关闭，没有对应开关；「允许全量覆盖」需单独设置，不受切换影响）。{desc}是否继续？",
    {
      mode: t(WORK_MODE_LABELS[mode]),
      n: WORK_MODE_SWITCH_TOGGLES.length,
      switches,
      desc: workModeDescription(mode),
    }
  );
}

export function renderAgentSections(ctx: SettingsSectionContext): void {
  // 真正授予权限的设置区必须说明边界：这是工作流约束，不是沙箱。
  ctx.containerEl.createDiv({
    cls: "sd-setup-hint",
    text: t("Sediment 提供的是工作流约束，不是沙箱：拥有本机文件系统权限的进程仍可绕过这些开关，请保持环境可信。"),
  });
  renderWorkModeSection(ctx);
  const { settings, save } = ctx;
  new Setting(ctx.containerEl).setName(t("始终审批的目录")).setDesc(t("多个目录用逗号分隔，优先于自动通过。"))
    .addText(field => field.setValue(settings.agentReviewFolders).onChange(value => {
      settings.agentReviewFolders = value;
      save();
    }));
  new Setting(ctx.containerEl).setName(t("自动通过新建笔记的目录"))
    .setDesc(t("确认模式下仅放行 write_note 的新建操作。留空关闭，文件桥和变更集仍需审批。"))
    .addText(field => field.setValue(settings.agentAutoCreateFolder).onChange(value => {
      settings.agentAutoCreateFolder = value.trim();
      save();
    }));
  new Setting(ctx.containerEl).setName(t("覆盖和恢复始终审批"))
    .addToggle(toggle => toggle.setValue(settings.agentReviewOverwrites).onChange(value => {
      settings.agentReviewOverwrites = value;
      save();
    }));
  renderPermissionSection(ctx);
  renderAgentFoldersSection(ctx);
}

function renderWorkModeSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  new Setting(containerEl)
    .setName(t("Agent 工作模式"))
    .setDesc(t("选择只读、仅新建、确认后写入或自动执行；「仅新建」档可读可新建，不修改已有笔记，写入直接落盘；「确认后写入」档下 Agent 的写操作会挂起为待审项，在看板「待审写入」中采纳后才落盘。实际权限仍受下方开关约束。"))
    .addDropdown((dropdown) => {
      for (const mode of WORK_MODES) dropdown.addOption(mode, t(WORK_MODE_LABELS[mode]));
      dropdown
        .setValue(settings.agentWorkMode)
        .onChange((value) => {
          const next = value as WorkMode;
          if (next === settings.agentWorkMode) return;
          // 切换档位会静默覆写下方权限开关，先说清楚要动哪几个；取消则还原下拉。
          void confirmAction(ctx.app, workModeSwitchConfirmText(next)).then((ok) => {
            if (!ok) {
              dropdown.setValue(settings.agentWorkMode);
              return;
            }
            settings.agentWorkMode = next;
            const permissions = permissionsForWorkMode(next);
            for (const toggle of WORK_MODE_SWITCH_TOGGLES) {
              settings[toggle.key] = permissions[toggle.permission];
            }
            // 「允许全量覆盖」是显式授权开关，切换档位不碰它；「允许删除」没有开关、恒为关闭。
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
    .setDesc(t("默认关闭：全量覆盖须显式开启，切换工作模式不会改动此开关；关闭时 Agent 只能用 patch_note 局部修改。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.agentAllowOverwrite).onChange((value) => {
        settings.agentAllowOverwrite = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("修改前存快照"))
    .setDesc(t("覆盖或 Patch 前保存原文，支持变更历史与一键恢复。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.enableAuditSnapshot).onChange((value) => {
        settings.enableAuditSnapshot = value;
        save();
      })
    );
}

function renderAgentFoldersSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  if (enabled(settings, "logs")) new Setting(containerEl)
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

  new Setting(containerEl)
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

  new Setting(containerEl)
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
}
