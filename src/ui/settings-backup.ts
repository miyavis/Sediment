/** 设置页「备份」分区：自动备份、保留份数与数据备份恢复。 */
import { Notice, Setting } from "obsidian";
import { localStamp } from "../utils/dates";
import { t, tf } from "../i18n";
import { confirmAction } from "./confirm-modal";
import { parseBackupKeep, parseRetentionCount, validateFolderInput } from "./settings-pure";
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

  // 审计保留与归档：上限之内保流畅，被挤出的记录先归档再清理，审计链不因上限而断。
  new Setting(containerEl)
    .setName(t("审计自动归档"))
    .setDesc(
      t("开启后，被保留上限挤出的调用流水、审批决定与快照索引先写入归档目录（按月 JSONL）再清理，审计链不因清理而断。快照归档只记索引，不含笔记正文。")
    )
    .addToggle((toggle) =>
      toggle.setValue(settings.auditAutoArchive).onChange((value) => {
        settings.auditAutoArchive = value;
        save();
      })
    );

  const retentionInput = (
    name: string,
    desc: string,
    key: "retentionCalls" | "retentionSnapshots" | "retentionMemos",
    fallback: number
  ): void => {
    new Setting(containerEl)
      .setName(t(name))
      .setDesc(t(desc))
      .addText((text) =>
        text
          .setPlaceholder(String(settings[key]))
          .setValue(String(settings[key]))
          .onChange((value) => {
            const { count, valid } = parseRetentionCount(value, fallback);
            settings[key] = count;
            if (!valid) new Notice(tf("保留条数需为正整数，已回退为 {n}", { n: fallback }));
            save();
          })
      );
  };
  retentionInput("调用记录保留条数", "默认 500；超出后最旧的先归档再清理。", "retentionCalls", 500);
  retentionInput("快照保留份数", "默认 200；超出后最旧的先归档再清理（只归档索引元数据）。", "retentionSnapshots", 200);
  retentionInput("速记保留条数", "默认 2000；速记已双写日记，超出后最旧的先归档再清理。", "retentionMemos", 2000);

  const archiveFolder = new Setting(containerEl)
    .setName(t("归档目录"))
    .setDesc(t("库内相对路径，默认 Sediment/archives/。"))
    .addText((text) =>
      text
        .setPlaceholder("Sediment/archives")
        .setValue(settings.archiveFolder)
        .onChange((value) => {
          const result = validateFolderInput(value, false);
          if (!result.ok) {
            new Notice(tf("文件夹名不合法：{name}", { name: result.invalid ?? value }));
            text.setValue(settings.archiveFolder);
            return;
          }
          settings.archiveFolder = result.value;
          save();
        })
    );
  archiveFolder.settingEl.setAttribute("data-setting-key", "archive-folder");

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

/**
 * data.json 损坏时的出口卡片。
 * 损坏后 store 走「保守保护」：保留恢复副本、阻塞写入、不初始化空库——用户必须能从设置页继续，
 * 否则只能手工去改配置文件。卡片由设置页顶部渲染，与分区详略无关，保证一定看得见。
 * confirm 注入只是为了单测能放行确认框；运行时默认走真实弹窗。
 */
export function renderDataCorruptionCard(
  ctx: SettingsSectionContext,
  confirm: typeof confirmAction = confirmAction
): void {
  const store = ctx.plugin.store;
  if (!store.dataCorrupted) return;

  const card = ctx.containerEl.createDiv({ cls: "sd-card sd-data-corrupted" });
  card.createDiv({ cls: "sd-card-title", text: t("数据文件已损坏，写入已暂停") });
  card.createDiv({
    cls: "sd-card-sub",
    text: t("为保护原始数据，Sediment 没有清空或新建空库，并已暂停写入。请在下面两个出口中选一个继续。"),
  });
  const reason = store.corruptionReason;
  if (reason) {
    card.createDiv({ cls: "sd-card-sub sd-recovery-warning", text: tf("损坏原因：{reason}", { reason }) });
  }

  const actions = card.createDiv({ cls: "sd-audit-actions" });
  actions.createEl("button", { text: t("重置为新库") }).onclick = () => {
    void (async () => {
      const ok = await confirm(
        ctx.app,
        t("重置为新库会丢弃 data.json 里的全部统计数据（笔记、日记与库内文件不受影响），并以空库重新开始。确定继续？")
      );
      if (!ok) return;
      try {
        // store 自己会提示重置结果与恢复副本位置，这里只负责刷新界面。
        await store.resetToFreshData();
        ctx.plugin.refreshViews();
        ctx.rerender();
      } catch (error) {
        new Notice(error instanceof Error ? error.message : String(error));
      }
    })();
  };

  // 备份选择区：点「从备份恢复」才列出，避免损坏时首屏堆满文件名。
  const list = card.createDiv({ cls: "sd-feed-list" });
  actions.createEl("button", { text: t("从备份恢复") }).onclick = () => {
    void (async () => {
      list.empty();
      try {
        // store 侧同步返回备份条目数组（不是 Promise）：name 直接喂给 restoreDataBackup，
        // savedAt/size 用于列表展示。
        const backups = store.listDataBackups();
        if (backups.length === 0) {
          list.createDiv({ cls: "sd-empty", text: t("备份目录里没有可用的 data.json 备份。") });
          return;
        }
        for (const backup of backups.slice(0, 20)) {
          const row = list.createDiv({ cls: "sd-feed-row sd-feed-row-audit" });
          // 备份时间来自文件 mtime（epoch ms）：脏数据不能直接 toISOString（会抛 RangeError）。
          const savedAt = new Date(backup.savedAt);
          const stamp = isNaN(savedAt.getTime()) ? "—" : localStamp(savedAt.toISOString());
          row.createSpan({
            text: `${backup.name} · ${stamp} · ${(backup.size / 1024).toFixed(1)} KB`,
            attr: { title: backup.name },
          });
          const rowActions = row.createDiv({ cls: "sd-audit-actions" });
          rowActions.createEl("button", { text: t("恢复") }).onclick = () => {
            void (async () => {
              const ok = await confirm(
                ctx.app,
                t("确认从该备份恢复统计数据？当前数据会先另存为恢复副本，恢复后看板立即重载。")
              );
              if (!ok) return;
              try {
                const result = await store.restoreDataBackup(backup.name);
                new Notice(
                  result.recovery === "none"
                    ? tf("已从 {name} 恢复（此前无数据，无需恢复副本）", { name: backup.name })
                    : tf("已从 {name} 恢复，恢复副本：{path}", { name: backup.name, path: result.recoveryPath })
                );
                ctx.plugin.refreshViews();
                ctx.rerender();
              } catch (error) {
                new Notice(error instanceof Error ? error.message : String(error));
              }
            })();
          };
        }
      } catch (error) {
        list.createDiv({
          cls: "sd-empty",
          text: tf("读取备份列表失败：{error}", {
            error: error instanceof Error ? error.message : String(error),
          }),
        });
      }
    })();
  };
}
