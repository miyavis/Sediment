import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { runBridge } from "../../scripts/node-fixture.mjs";
import { parseBridgeProposal } from "../../src/agent/bridge-schema";
import { AgentServer } from "../../src/agent/server";
import { fakeConfirmPlugin, freePort, rawHttp, seedAgentMemo } from "../helpers";

const baseKnowledge = { title: "Transport fixture", content: "Fixture body" };
const customOptions = {
  template: "custom",
  templatePath: "Templates/Research.md",
  sections: { experiment: "Two control runs" },
};
const customBody = "# Trial\n\n{{content}}\n\n{{section:experiment}}\n";
const token = "knowledge-test-token";

async function withKnowledgeServer(
  run: (ctx: ReturnType<typeof fakeConfirmPlugin>, base: string) => Promise<void>
) {
  const port = await freePort();
  const ctx = fakeConfirmPlugin({
    profile: "enhanced",
    agentWorkMode: "auto",
    agentServerEnabled: true,
    agentServerPort: port,
    agentServerToken: token,
  }, { [customOptions.templatePath]: customBody });
  ctx.plugin.agentApi = ctx.api;
  ctx.plugin.manifest = { version: "2.0.4" };
  const server = new AgentServer(ctx.plugin as never);
  await server.applySettings();
  try {
    await run(ctx, `http://127.0.0.1:${port}`);
  } finally {
    await server.stop();
    await ctx.store.flush();
  }
}

test("knowledge transport: MCP exposes and forwards custom options with task binding and approval", async () => {
  await withKnowledgeServer(async (ctx, base) => {
    const { id: taskId } = seedAgentMemo(ctx);
    const lease = { runId: "knowledge-run", leaseToken: "ab".repeat(32) };
    await ctx.api.claimAgentTask(taskId, false, {
      taskRaw: { ...lease, revision: 0, commandId: "claim-knowledge" },
    });
    const taskBinding = { ...lease, taskId, revision: 1, commandId: "write-knowledge" };
    const args = {
      ...baseKnowledge, ...customOptions,
      source: "https://example.org/research",
      changeSetId: "knowledge-review", rationale: "Verify curated template",
      idempotencyKey: "client-retry-key",
      taskBinding,
    };
    const request = (id: number, method: string, params: Record<string, unknown>) => ({ jsonrpc: "2.0", id, method, params });
    const invoke = (id: number, values: Record<string, unknown>) => request(id, "tools/call", { name: "add_knowledge", arguments: values });
    const input = [
      request(1, "tools/list", {}),
      invoke(2, args),
      invoke(3, { ...baseKnowledge, template: "unexpected" }),
      invoke(4, { ...baseKnowledge, ...customOptions, sections: [] }),
      invoke(5, { ...baseKnowledge, ...customOptions, sections: { experiment: "x".repeat(8193) } }),
    ].map(item => JSON.stringify(item)).join("\n") + "\n";
    const bridge = await runBridge(path.resolve("mcp-server/index.mjs"), input, { ...process.env, SEDIMENT_URL: base, SEDIMENT_TOKEN: token });
    assert.equal(bridge.status, 0, bridge.stderr);
    type Reply = { id: number; result: {
      tools?: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
      isError?: boolean; content?: { text: string }[];
    } };
    const replies = (bridge.stdout.trim().split("\n").map(line => JSON.parse(line)) as Reply[]);
    const knowledge = replies.find(reply => reply.id === 1)?.result.tools?.find(tool => tool.name === "add_knowledge");
    for (const key of ["template", "templatePath", "sections", "taskBinding"]) {
      assert.ok(knowledge?.inputSchema.properties[key], key);
    }
    for (const id of [3, 4, 5]) {
      assert.equal(replies.find(reply => reply.id === id)?.result.isError, true, bridge.stdout);
    }
    const result = replies.find(reply => reply.id === 2)?.result;
    assert.ok(result?.content?.[0] && !result.isError, bridge.stdout);
    assert.equal(ctx.pendingWrites.length, 1);
    const pending = ctx.pendingWrites[0];
    assert.equal(pending.changeSetId, "knowledge-review");
    assert.equal(pending.request.kind, "knowledge");
    assert.equal(pending.taskGuard?.taskId, taskId);
    assert.ok(!JSON.stringify(pending).includes(lease.leaseToken));
    assert.match(pending.after ?? "", /Two control runs/);
    assert.equal(ctx.files.has(pending.path), false);
    await ctx.api.approvePendingWrite(pending.id);
    assert.equal(ctx.files.get(pending.path), pending.after);
  });
});

test("knowledge transport: HTTP rejects invalid template options without creating a note", async () => {
  await withKnowledgeServer(async (ctx, base) => {
    const post = (values: Record<string, unknown>) => {
      const payload = JSON.stringify({ ...baseKnowledge, ...values });
      return rawHttp(Number(new URL(base).port),
        `POST /knowledge HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer ${token}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
    };
    const malformed: Record<string, unknown>[] = [
      { title: 7 },
      { content: false },
      { template: null },
      { template: "unknown" },
      { template: "custom" },
      { template: "custom", templatePath: 3 },
      { template: "custom", templatePath: "../outside.md" },
      { template: "custom", templatePath: `${"t".repeat(512)}.md` },
      { template: "research", templatePath: "Templates/Research.md" },
      { template: "research", sections: [] },
      { template: "research", sections: { question: "x".repeat(8193) } },
      { template: "research", sections: { imaginary: "unsupported" } },
      { template: "custom", templatePath: "Templates/Research.md", sections: { constructor: "blocked" } },
      { template: "research", tags: "one-tag" },
      { template: "research", tags: [3] },
      { template: "research", links: [3] },
      { template: "research", links: null },
      { template: "research", folder: 12 },
      { template: "research", folder: {} },
      { template: "research", category: 3 },
      { template: "research", agent: null },
      { template: "research", source: false },
    ];
    for (const values of malformed) {
      const reply = await post(values);
      assert.match(reply, /^HTTP\/1\.1 400/);
    }
    assert.equal(ctx.pendingWrites.length, 0);
    assert.deepEqual([...ctx.files.keys()], [customOptions.templatePath]);

    // Legacy default calls keep their prior metadata coercion behavior.
    const legacy = await post({ tags: "one-tag", links: [3] });
    assert.match(legacy, /^HTTP\/1\.1 200/);
    const note = [...ctx.files.keys()].find(file => file !== customOptions.templatePath);
    assert.ok(note);
    assert.match(ctx.files.get(note) ?? "", /Fixture body/);
    assert.match(ctx.files.get(note) ?? "", /tags: \[\]/);
    assert.match(ctx.files.get(note) ?? "", /links:\n  - "3"/);
  });
});

test("knowledge transport: file bridge keeps supported options, rejects malformed requests and remains approval-only", async () => {
  const proposal = (options: Record<string, unknown>) => ({
    version: 1, agent: "bridge-fixture", tool: "add_knowledge",
    args: { input: { ...baseKnowledge, ...options } },
  });
  const valid = parseBridgeProposal("template-fixture", proposal(customOptions));
  assert.ok(valid.ok && valid.proposal.tool === "add_knowledge");
  assert.deepEqual(JSON.parse(JSON.stringify(valid.proposal.args.input)), { ...baseKnowledge, ...customOptions });
  for (const options of [
    { template: "unknown" },
    { ...customOptions, templatePath: [] },
    { ...customOptions, sections: { experiment: null } },
  ]) {
    const invalid = parseBridgeProposal("invalid-fixture", proposal(options));
    assert.ok(!invalid.ok);
    assert.equal(invalid.reason, "invalid_schema");
  }
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { [customOptions.templatePath]: customBody });
  try {
    const held = await ctx.api.importBridgeProposal(valid.proposal);
    const pending = ctx.pendingWrites.find(item => item.id === held.pendingId);
    assert.ok(pending);
    assert.match(pending.after ?? "", /Two control runs/);
    assert.equal(ctx.files.has(held.path), false);
    await ctx.api.approvePendingWrite(held.pendingId);
    assert.equal(ctx.files.get(held.path), pending.after);
  } finally {
    await ctx.store.flush();
  }
});
