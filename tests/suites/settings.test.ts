// settings — 设置页纯函数：工作模式权限矩阵与输入解析
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  permissionsForWorkMode,
  parseDailyNoteFormat,
  parseBackupKeep,
  parsePort,
} from "../../src/ui/settings-pure";
import { WORK_MODES } from "../../src/agent/work-mode";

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