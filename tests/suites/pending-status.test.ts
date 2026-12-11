/** Agent 查询自己的待审状态：pendingStatus 的状态口径、读门禁与 HTTP GET /pending 契约。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../src/agent/api";
import { AgentServer } from "../../src/agent/server";
import {
  asApiError,
  fakeConfirmPlugin,
  freePort,
  pendingIdOf,
  rawHttp,
  type HoldResult,
} from "../helpers";

test("pendingStatus：挂起中为 pending，采纳后 approved、驳回后 rejected", async () => {
  // 本组测的是 pending 状态机而非覆盖默认值：显式开启全量覆盖。
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, { "notes/a.md": "old\n" });
  const id = pendingIdOf((await ctx.api.writeNote("notes/a.md", "new", "overwrite")) as HoldResult);
  assert.deepEqual(ctx.api.pendingStatus(id).map((item) => item.status), ["pending"]);

  await ctx.api.approvePendingWrite(id);
  const approved = ctx.api.pendingStatus(id);
  assert.equal(approved.length, 1, "已采纳的写入仍要能查到状态");
  assert.equal(approved[0].status, "approved");
  assert.equal(approved[0].path, "notes/a.md");

  const secondId = pendingIdOf((await ctx.api.writeNote("notes/b.md", "x", "create")) as HoldResult);
  ctx.api.rejectPendingWrite(secondId);
  assert.equal(ctx.api.pendingStatus(secondId)[0].status, "rejected");
});

test("pendingStatus：失效的待审项报 stale，不能继续报 pending", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, { "notes/a.md": "old\n" });
  const id = pendingIdOf((await ctx.api.writeNote("notes/a.md", "new", "overwrite")) as HoldResult);
  ctx.pendingWrites[0].stale = true;
  assert.equal(ctx.api.pendingStatus(id)[0].status, "stale");
});

test("pendingStatus：列表合并待审与已决定条目并过滤越权路径；单条越权 403、未知 id 404", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, {
    "notes/a.md": "old\n",
    "private/b.md": "old\n",
  });
  const allowed = pendingIdOf((await ctx.api.writeNote("notes/a.md", "new", "overwrite")) as HoldResult);
  const denied = pendingIdOf((await ctx.api.writeNote("private/b.md", "new", "overwrite")) as HoldResult);
  await ctx.api.approvePendingWrite(denied);
  // 查询前把访问模式收窄到白名单：列表只留可达路径，单条越权直接 403。
  ctx.store.settings.agentAccessMode = "allowlist";
  ctx.store.settings.agentAllowedFolders = "notes";

  const list = ctx.api.pendingStatus();
  assert.deepEqual(list.map((item) => item.path), ["notes/a.md"], "越权路径的待审与决定都不得出现在列表里");
  assert.equal(list[0].id, allowed);
  assert.equal(list[0].status, "pending");
  assert.throws(() => ctx.api.pendingStatus(denied), (error) => asApiError(error).code === "FORBIDDEN");
  assert.throws(() => ctx.api.pendingStatus("pw-nope"), (error) => asApiError(error).code === "NOT_FOUND");
});

test("pendingStatus：关闭「允许读取」时列表与单条都 403", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm", agentAllowOverwrite: true }, { "notes/a.md": "old\n" });
  const id = pendingIdOf((await ctx.api.writeNote("notes/a.md", "new", "overwrite")) as HoldResult);
  ctx.store.settings.agentAllowRead = false;
  assert.throws(() => ctx.api.pendingStatus(), (error) => asApiError(error).code === "OPERATION_DENIED");
  assert.throws(() => ctx.api.pendingStatus(id), (error) => asApiError(error).code === "OPERATION_DENIED");
});

test("GET /pending：HTTP 暴露待审状态，未知 id 透传 404 与错误码", async () => {
  const port = await freePort();
  const plugin = {
    store: {
      settings: { agentServerEnabled: true, agentServerPort: port, agentServerToken: "unit-token" },
      logDiagnostic: () => {},
      toolCalls: [] as Array<Record<string, unknown>>,
      dropToolCall: () => {},
    },
    agentApi: {
      logToolCall: () => null,
      callMeta: () => ({}),
      pendingStatus: (id?: string) => {
        if (id && id !== "pw-1") throw new ApiError("NOT_FOUND", `待审写入不存在：${id}`, 404);
        return [
          {
            id: "pw-1",
            status: "pending",
            path: "notes/a.md",
            tool: "write_note",
            agent: "qoder",
            time: "2026-11-22T10:00:00.000Z",
          },
        ];
      },
    },
    manifest: { version: "1.6.1" },
  } as unknown as ConstructorParameters<typeof AgentServer>[0];
  const server = new AgentServer(plugin);
  await server.applySettings();
  try {
    const host = "Host: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer unit-token\r\n\r\n";
    const list = await rawHttp(port, `GET /pending HTTP/1.1\r\n${host}`);
    assert.match(list, /^HTTP\/1\.1 200/);
    assert.match(list, /"status":"pending"/);
    const single = await rawHttp(port, `GET /pending?id=pw-1 HTTP/1.1\r\n${host}`);
    assert.match(single, /^HTTP\/1\.1 200/);
    const missing = await rawHttp(port, `GET /pending?id=pw-nope HTTP/1.1\r\n${host}`);
    assert.match(missing, /^HTTP\/1\.1 404/);
    assert.match(missing, /NOT_FOUND/);
  } finally {
    await server.stop();
  }
});
