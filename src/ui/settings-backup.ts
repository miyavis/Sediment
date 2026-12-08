/** 设置页「备份」分区：自动备份、保留份数与数据备份恢复。 */
import { Notice, Setting } from "obsidian";
import { localStamp } from "../utils/dates";
import { t, tf } from "../i18n";
import { confirmAction } from "./confirm-modal";
import { parseBackupKeep, validateFolderInput } from "./settings-pure";
import type { SettingsSectionContext } from "./settings-context";

export function renderBackupSection(ctx: SettingsSectionContext): void {
  const { containerEl, settings, save } = ctx;
  new Setting(containerEl)
    .setName(t("自动备份统计数据"))
    .setDesc(t("把 data.json 备份写入库内普通文件夹，避免配置文件夹被同步工具忽略。"))
    .addToggle((toggle) =>
      toggle.setValue(settings.backupEnabled).onChange((value) => {
        settings.backupEnabled = value;
        save();
      })
    );

  new Setting(containerEl)
    .setName(t("备份目录"))
    .setDesc(t("库内相对路径，默认 Sediment/backups/。"))
    .addText((text) =>
      text
        .setPlaceholder("Sediment/backups")
        .setValue(settings.backupFolder)
        .onChange((value) => {
          const result = validateFolderInput(value, false);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.backupFolder);
            return;
          }
          settings.backupFolder = result.value;
          save();
        })
    );

  new Setting(containerEl)
    .setName(t("保留备份份数"))
    .addText((text) =>
      text
        .setPlaceholder("10")
        .setValue(String(settings.backupKeep))
        .onChange((value) => {
          const { count, valid } = parseBackupKeep(value);
          settings.backupKeep = count;
          // 静默回退会让用户误以为输入已生效：非法输入明确提示。
          if (!valid) new Notice(t("保留份数需为正整数，已回退为 10"));
          save();
        })
    );
  renderRecoveryList(ctx);
}

function renderRecoveryList(ctx: SettingsSectionContext): void {
  const { containerEl } = ctx;
  containerEl.createDiv({ cls: "sd-card-title", text: t("数据备份恢复") });
  containerEl.createDiv({
    cls: "sd-card-sub",
    text: t("列出备份目录中的 data.json 备份，可一键恢复统计数据。恢复前会先把当前数据另存为恢复副本，恢复错了也能再恢复一次。"),
  });
  containerEl.createDiv({
    cls: "sd-card-sub",
    text: t("备份目录为库根目录时，列表可能混入你自己创建的 data-*.json；恢复前会校验内容格式，损坏或非本插件数据会被拒绝。"),
  });
  if (ctx.plugin.store.isPersistenceBlocked) {
    containerEl.createDiv({
      cls: "sd-card-sub sd-recovery-warning",
      text: t("数据写入已暂停以保护原始数据；恢复一份有效备份可解除暂停。"),
    });
  }
  const backups = ctx.plugin.store.listDataBackups();
  if (backups.length === 0) {
    containerEl.createDiv({ cls: "sd-empty", text: t("还没有数据备份。开启「自动备份统计数据」后，备份会出现在这里。") });
    return;
  }
  const list = containerEl.createDiv({ cls: "sd-feed-list" });
  for (const backup of backups.slice(0, 20)) {
    const row = list.createDiv({ cls: "sd-feed-row sd-feed-row-audit" });
    // 备份时间来自文件 mtime（epoch ms）：脏数据不能直接 toISOString（会抛 RangeError）。
    const savedAt = new Date(backup.savedAt);
    const stamp = isNaN(savedAt.getTime()) ? "—" : localStamp(savedAt.toISOString());
    row.createSpan({
      text: `${backup.name} · ${stamp} · ${(backup.size / 1024).toFixed(1)} KB`,
      attr: { title: backup.name },
    });
    const actions = row.createDiv({ cls: "sd-audit-actions" });
    actions.createEl("button", { text: t("恢复") }).onclick = () => {
      void confirmAction(
        ctx.app,
        t("确认从该备份恢复统计数据？当前数据会先另存为恢复副本，恢复后看板立即重载。")
      ).then((ok) => {
        if (!ok) return;
        void ctx.plugin.store.restoreDataBackup(backup.name).then((result) => {
          if (result.recovery === "none") {
            // 全新安装没有当前数据可备份：无需恢复副本，不是失败。
            new Notice(tf("已从 {name} 恢复（此前无数据，无需恢复副本）", { name: backup.name }));
          } else {
            new Notice(tf("已从 {name} 恢复，恢复副本：{path}", { name: backup.name, path: result.recoveryPath }));
          }
          ctx.plugin.refreshViews();
          ctx.rerender();
        }).catch((error) => {
          new Notice(error instanceof Error ? error.message : String(error));
        });
      });
    };
  }
}
