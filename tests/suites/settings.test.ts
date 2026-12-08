// settings — 设置页纯函数：工作模式权限矩阵与输入解析
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  permissionsForWorkMode,
  parseDailyNoteFormat,
  parseBackupKeep,
  parsePort,
  validateFolderInput,
} from "../../src/ui/settings-pure";
import { WORK_MODES } from "../../src/agent/work-mode";
import { SETTINGS_SECTIONS, SIMPLE_SECTION_IDS, ADVANCED_SETTING_KEYS } from "../../src/ui/settings-sections";

test("SIMPLE_SECTION_IDS：简洁模式必须包含基础与备份，排除统计口径与检索增强", () => {
  assert.deepEqual(
    SETTINGS_SECTIONS.filter((section) => SIMPLE_SECTION_IDS.has(section.id)).map((section) => section.id),
    ["basics", "agent", "backup", "connection", "clients"],
    "首屏按声明顺序保留基础、备份与 Agent 接入"
  );
  assert.ok(!SIMPLE_SECTION_IDS.has("stats"), "统计权重留在「全部」");
  assert.ok(!SIMPLE_SECTION_IDS.has("search"), "检索增强留在「全部」");
});

test("ADVANCED_SETTING_KEYS：高级项按稳定 key 标记，不依赖会随语言变化的显示名", () => {
  assert.deepEqual([...ADVANCED_SETTING_KEYS].sort(), [
    "denied-tags",
    "knowledge-categories",
    "work-log-folder",
  ]);
});

test("permissionsForWorkMode：只读档只开读取", () => {
  assert.deepEqual(permissionsForWorkMode("readonly"), {
    read: true,
    create: false,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("permissionsForWorkMode：草稿档开读取与新建，不开修改/覆盖", () => {
  assert.deepEqual(permissionsForWorkMode("draft"), {
    read: true,
    create: true,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("permissionsForWorkMode：确认与自动档开放写入，但删除始终关闭", () => {
  for (const mode of ["confirm", "auto"] as const) {
    assert.deepEqual(permissionsForWorkMode(mode), {
      read: true,
      create: true,
      patch: true,
      overwrite: true,
      delete: false,
    });
  }
});

test("permissionsForWorkMode：所有档位都不得开放删除", () => {
  for (const mode of WORK_MODES) {
    assert.equal(permissionsForWorkMode(mode).delete, false, `${mode} 不应允许删除`);
  }
});

test("permissionsForWorkMode：未知档位回退最小权限，不开放写入", () => {
  const unknown = permissionsForWorkMode("bogus" as never);
  assert.deepEqual(unknown, {
    read: true,
    create: false,
    patch: false,
    overwrite: false,
    delete: false,
  });
});

test("parseDailyNoteFormat：接受 YYYY / MM / DD 组合，空值回退默认", () => {
  assert.deepEqual(parseDailyNoteFormat("YYYY-MM-DD"), { format: "YYYY-MM-DD", unsupported: [] });
  assert.deepEqual(parseDailyNoteFormat("YYYY/MM/DD"), { format: "YYYY/MM/DD", unsupported: [] });
  assert.deepEqual(parseDailyNoteFormat(""), { format: "YYYY-MM-DD", unsupported: [] });
});

test("parseDailyNoteFormat：返回不受支持的占位符供调用方提示", () => {
  assert.deepEqual(parseDailyNoteFormat("YYYY-MM-DD-HH"), {
    format: "YYYY-MM-DD-HH",
    unsupported: ["HH"],
  });
  assert.deepEqual(parseDailyNoteFormat("yyyy-mm-dd"), {
    format: "yyyy-mm-dd",
    unsupported: ["yyyy", "mm", "dd"],
  });
});

test("parseBackupKeep：仅正整数有效，否则回退 10", () => {
  assert.deepEqual(parseBackupKeep("10"), { count: 10, valid: true });
  assert.deepEqual(parseBackupKeep("1"), { count: 1, valid: true });
  for (const value of ["0", "-3", "2.5", "abc", ""]) {
    assert.deepEqual(parseBackupKeep(value), { count: 10, valid: false }, `输入 ${value}`);
  }
});

test("parsePort：只接受 1–65535 的整数", () => {
  assert.equal(parsePort("27123"), 27123);
  assert.equal(parsePort("1"), 1);
  assert.equal(parsePort("65535"), 65535);
  for (const value of ["0", "65536", "-1", "1.5", "abc", ""]) {
    assert.equal(parsePort(value), null, `输入 ${value}`);
  }
});

test("validateFolderInput：列表拆分归一化，拒绝越界与非法写法", () => {
  assert.deepEqual(validateFolderInput("knowledge, projects，agent-logs ", true), {
    ok: true,
    value: "knowledge, projects, agent-logs",
  });
  assert.deepEqual(validateFolderInput("", true), { ok: true, value: "" });
  assert.deepEqual(validateFolderInput("Sediment/knowledge/", false), {
    ok: true,
    value: "Sediment/knowledge",
  });
  for (const value of ["../secret", "a/../b", "/etc", "C:/x", "a\\b", "a//b", ".", "财务.", "a/项目."]) {
    const result = validateFolderInput(value, false);
    assert.equal(result.ok, false, `应拒绝 ${value}`);
    assert.ok(result.invalid, "应给出首个不合法片段");
  }
  assert.equal(validateFolderInput("知识/项目", false).ok, true, "CJK 与子路径合法");
});