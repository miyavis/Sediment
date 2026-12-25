import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../../src/data/store";
import { sanitizeLoadedData } from "../../src/data/store-sanitize";
import { MemoManager } from "../../src/features/memo";
import { contentHash } from "../../src/utils/hash";
import { AgentServer } from "../../src/agent/server";
import { executeTaskAction, taskStatus } from "../../src/agent/task-ledger";
import { fakeConfirmPlugin, seedAgentMemo, freePort, rawHttp, pendingIdOf, fakeVault, fakePluginWith } from "../helpers";

test("task v2: concurrent authorized workers cannot claim same task twice", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const memo = seedAgentMemo(ctx);
  try {
    const results = await Promise.allSettled([
      ctx.api.claimAgentTask(memo.id, false, { agent: "one", taskRaw: { commandId: "one", revision: 0, runId: "one", leaseToken: "ab".repeat(32) } }),
      ctx.api.claimAgentTask(memo.id, false, { agent: "two", taskRaw: { commandId: "two", revision: 0, runId: "two", leaseToken: "cd".repeat(32) } }),
    ]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  } finally { await ctx.store.flush(); }
});

test("task v2: unclaimed task cannot be completed by Agent without deliverable", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const memo = seedAgentMemo(ctx);
  try {
    await assert.rejects(ctx.api.completeAgentTask(memo.id, undefined, false, { agent: "one" }));
    assert.deepEqual(memo.tags, ["to-agent"]);
  } finally { await ctx.store.flush(); }
});

const lease = { runId: "worker", leaseToken: "ab".repeat(32) };
const cmd = (revision: number, commandId: string) => ({ ...lease, revision, commandId });

test("task v2 HTTP: separate idempotency scopes compete for task, status and mine hide lease digest", async () => {
  const port = await freePort();
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", profile: "enhanced", agentServerEnabled: true, agentServerPort: port, agentServerToken: "test-token" });
  const memo = seedAgentMemo(ctx);
  ctx.plugin.agentApi = ctx.api; ctx.plugin.manifest = { version: "2.0.1" };
  const server = new AgentServer(ctx.plugin as never);
  const post = (agent: string, key: string, payload: Record<string, unknown>, route = "claim") => {
    const body = JSON.stringify(payload);
    return rawHttp(port, `POST /agent-task/${route}?agent=${agent} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer test-token\r\nIdempotency-Key: ${key}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  await server.applySettings();
  try {
    const replies = await Promise.all([post("a","key-a",{id:memo.id,...cmd(0,"a")}),post("b","key-b",{id:memo.id,...cmd(0,"b")})]);
    assert.equal(replies.filter(r => /^HTTP\/1.1 200/.test(r)).length, 1, replies.join("\n"));
    assert.equal(replies.filter(r => /^HTTP\/1.1 409/.test(r)).length, 1);
    const result = taskStatus(ctx.api, memo.id);
    assert.ok(!JSON.stringify(result).includes("digest"));
    assert.ok(!JSON.stringify(ctx.store.data).includes(lease.leaseToken));
    assert.equal((taskStatus(ctx.api, undefined, {runId:lease.runId,leaseToken:lease.leaseToken}) as unknown[]).length, 1);
    assert.equal((taskStatus(ctx.api, undefined, {runId:lease.runId,leaseToken:"cd".repeat(32)}) as unknown[]).length, 0);
    ctx.files.set("result.md", "answer");
    const wrong = await post("a","wrong",{id:memo.id,...cmd(1,"wrong"),leaseToken:"cd".repeat(32),resultPath:"result.md"},"complete");
    assert.match(wrong, /^HTTP\/1.1 409/);
    const submit = await post("a","submit",{id:memo.id,...cmd(1,"submit"),resultPath:"result.md"},"complete");
    assert.match(submit, /^HTTP\/1.1 200/);
    assert.equal(ctx.store.data.agentTasks?.[0].state, "review");
    await ctx.api.completeAgentTask(memo.id, undefined, true);
    assert.equal(ctx.store.data.agentTasks?.[0].state, "completed");
  } finally { await server.stop(); await ctx.store.flush(); }
});

test("task v2: steering invalidates old task approval and lease; old result cannot land", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"confirm"});
  const memo = seedAgentMemo(ctx);
  const target = "Sediment/daily/" + memo.date + ".md"; ctx.files.set(target,"# daily");
  try {
    const held = await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    assert.ok("pending" in held);
    await executeTaskAction(ctx.api,"steer",memo.id,undefined,true,{taskRaw:{revision:0,commandId:"steer",text:"New direction"}});
    await assert.rejects(ctx.api.approvePendingWrite(pendingIdOf(held as never)));
    assert.equal(ctx.store.data.agentTasks?.[0].state,"queued");
    assert.equal(ctx.store.data.pendingWrites[0].stale,true);
    assert.equal(ctx.store.data.agentTasks?.[0].revision,1);
  } finally { await ctx.store.flush(); }
});

test("task v2: expired lease and modified result block submission or acceptance", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"auto"});
  const memo=seedAgentMemo(ctx);ctx.files.set("result.md","answer");
  try {
    await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    const record = ctx.store.data.agentTasks![0];
    record.lease!.expiresAt = Date.now()-1;
    await assert.rejects(ctx.api.completeAgentTask(memo.id,"result.md",false,{taskRaw:cmd(1,"submit")}));
    record.lease!.expiresAt = Date.now()+600000;
    await ctx.api.completeAgentTask(memo.id,"result.md",false,{taskRaw:cmd(1,"submit")});
    ctx.files.set("result.md","different");
    await assert.rejects(ctx.api.completeAgentTask(memo.id,undefined,true));
    assert.equal(ctx.store.data.agentTasks![0].state,"review");
  } finally { await ctx.store.flush(); }
});

test("task v2: interrupted projection becomes uncertain and restart does not replay", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"auto"});const memo=seedAgentMemo(ctx);
  try {
    ctx.plugin.memos.syncTags=async()=>{throw new Error("projection failure");};
    await assert.rejects(ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")}));
    assert.equal(ctx.store.data.agentTasks![0].state,"uncertain");
    await ctx.store.recoverInterruptedWrites();
    await assert.rejects(ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"retry")}));
    assert.equal(ctx.store.data.agentTasks![0].applying?.commandId,"claim");
  } finally { await ctx.store.flush(); }
});

test("task v2: actual MemoManager projection, unique moved source, and restart decision reconciliation", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"confirm"});
  const memo = seedAgentMemo(ctx);
  const record = ctx.store.data.memos[0];
  record.sourcePath = "source.md"; record.sourceLine = 1;
  ctx.files.set("source.md", "moved\n- [ ] " + memo.text + "\n");
  const target = "Sediment/daily/" + memo.date + ".md";
  ctx.files.set(target, "> [!memo] 00:00 #to-agent %%memo:m1%%\n> " + memo.text);
  ctx.plugin.memos = new MemoManager(ctx.plugin as never);
  try {
    const proposal = await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    const pendingId = pendingIdOf(proposal as never);
    const held = {...ctx.store.data.pendingWrites[0], transactionState: "applying" as const};
    await ctx.api.approvePendingWrite(pendingId);
    assert.match(ctx.files.get(target)!, /#agent-in-progress/);
    assert.equal(ctx.store.data.agentTasks![0].events[0].projectionHash, contentHash(ctx.files.get(target)!));
    ctx.store.data.pendingWrites.push(held); ctx.store.data.writeDecisions = [];
    await ctx.store.recoverInterruptedWrites();
    assert.equal(ctx.store.data.pendingWrites.length,0);
    assert.equal(ctx.store.data.writeDecisions[0].reason,"recovered_after_restart");
    assert.equal(ctx.store.data.agentTasks![0].state,"running");
  } finally { await ctx.store.flush(); }
});

test("task v2 HTTP: bound note approval is invalidated by owner correction and command is idempotent", async () => {
  const port = await freePort();
  const ctx = fakeConfirmPlugin({profile:"enhanced",agentWorkMode:"auto",agentServerEnabled:true,agentServerPort:port,agentServerToken:"test-token"},{ "notes/target.md": "before" });
  const memo = seedAgentMemo(ctx);
  ctx.plugin.agentApi=ctx.api;ctx.plugin.manifest={version:"2.0.1"};
  const server=new AgentServer(ctx.plugin as never);
  const post=(payload:Record<string,unknown>, key:string)=>{
    const body=JSON.stringify(payload);
    return rawHttp(port,`POST /note HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer test-token\r\nIdempotency-Key: ${key}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  await server.applySettings();
  try {
    await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    const body={path:"notes/target.md",mode:"append",content:"one",taskBinding:{taskId:memo.id,...cmd(1,"bound1")}};
    assert.match(await post(body,"external-1"),/^HTTP\/1.1 200/);
    assert.match(await post(body,"external-2"),/^HTTP\/1.1 200/);
    assert.equal((ctx.files.get("notes/target.md")!.match(/one/g)??[]).length,1);
    ctx.store.settings.agentWorkMode="confirm";
    const proposal={...body,content:"two",taskBinding:{taskId:memo.id,...cmd(1,"bound2")}};
    assert.match(await post(proposal,"key-new"),/^HTTP\/1.1 200/);
    const pending=ctx.store.data.pendingWrites[0];
    assert.equal(pending.taskGuard?.commandId,"bound2");
    assert.ok(!JSON.stringify(pending).includes(lease.leaseToken));
    await executeTaskAction(ctx.api,"steer",memo.id,undefined,true,{taskRaw:{revision:1,commandId:"change",text:"Correct target"}});
    await assert.rejects(ctx.api.approvePendingWrite(pending.id));
    assert.ok(!ctx.files.get("notes/target.md")!.includes("two"));
    assert.match(await post(proposal,"new-attempt"),/^HTTP\/1.1 409/);
  } finally { await server.stop();await ctx.store.flush(); }
});

test("task v2: corrupt or duplicate ledger records retain an uncertain task from newer projection tags", () => {
  const raw = { id:"m1",date:"2026-12-25",time:"00:00",text:"task",tags:["agent-task-review"],converted:false };
  const malformed = { ...raw, state:"review", revision:"bad" };
  for (const items of [[malformed],[malformed,malformed]]) {
    const loaded = sanitizeLoadedData({ memos:[raw], agentTasks:items as never });
    assert.equal(loaded.agentTasks?.[0]?.id,"m1");
    assert.equal(loaded.agentTasks?.[0]?.state,"uncertain");
  }
});

test("task v2: a task's own projected note may not be a submitted artifact",async()=>{
  const ctx=fakeConfirmPlugin({agentWorkMode:"auto"});const memo=seedAgentMemo(ctx);
  const path="Sediment/daily/"+memo.date+".md";ctx.files.set(path,"# daily");
  try {
    await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    await assert.rejects(ctx.api.completeAgentTask(memo.id,path,false,{taskRaw:cmd(1,"submit")}));
    await assert.rejects(ctx.api.completeAgentTask(memo.id,"/"+path,false,{taskRaw:cmd(1,"submit2")}));
    assert.equal(ctx.store.data.agentTasks![0].state,"running");
  } finally { await ctx.store.flush(); }
});

test("task v2 HTTP: completed claim receipt must honor current memo source policy",async()=>{
  const port=await freePort();const ctx=fakeConfirmPlugin({profile:"enhanced",agentWorkMode:"auto",agentServerEnabled:true,agentServerPort:port,agentServerToken:"test-token"});
  const memo=seedAgentMemo(ctx);ctx.store.data.memos[0].sourcePath="private/source.md";ctx.files.set("private/source.md","- [ ] "+memo.text);
  ctx.plugin.agentApi=ctx.api;ctx.plugin.manifest={version:"2.0.1"};
  const server=new AgentServer(ctx.plugin as never);
  const body=JSON.stringify({id:memo.id,...cmd(0,"claim")});
  const request=()=>rawHttp(port,`POST /agent-task/claim HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer test-token\r\nIdempotency-Key: claim-receipt\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  await server.applySettings();
  try{
    assert.match(await request(),/^HTTP\/1.1 200/);
    ctx.store.settings.deniedFolders="private";
    const replay=await request();
    assert.match(replay,/^HTTP\/1.1 403/);
    assert.ok(!replay.includes("private/source.md"));
  }finally{await server.stop();await ctx.store.flush();}
});

test("task v2: checkpoint no-op projection with durable applied event reconciles after restart", async () => {
  const ctx=fakeConfirmPlugin({agentWorkMode:"auto"});const memo=seedAgentMemo(ctx);
  const target="Sediment/daily/"+memo.date+".md";ctx.files.set(target,"> [!memo] 00:00 #to-agent %%memo:m1%%\n> "+memo.text);
  ctx.plugin.memos=new MemoManager(ctx.plugin as never);
  try {
    await ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")});
    ctx.store.settings.agentWorkMode="confirm";
    const held=await executeTaskAction(ctx.api,"checkpoint",memo.id,undefined,false,{taskRaw:{...cmd(1,"checkpoint"),checkpoint:"external-c1"}});
    const pendingId=pendingIdOf(held as never);
    const record={...ctx.store.data.pendingWrites[0],transactionState:"applying" as const};
    assert.equal(record.tool,"checkpoint_agent_task");
    const before=ctx.files.get(target);
    await ctx.api.approvePendingWrite(pendingId);
    assert.equal(ctx.files.get(target),before);
    ctx.store.data.pendingWrites.push(record);ctx.store.data.writeDecisions=[];
    await ctx.store.recoverInterruptedWrites();
    assert.equal(ctx.store.data.pendingWrites.length,0);
    assert.equal(ctx.store.data.writeDecisions[0].reason,"recovered_after_restart");
  } finally { await ctx.store.flush(); }
});

test("task v2: failed confirm persistence leaves no approvable task",async()=>{
  const ctx=fakeConfirmPlugin({agentWorkMode:"confirm"});const memo=seedAgentMemo(ctx);
  const save=ctx.store.saveCritical.bind(ctx.store);
  ctx.store.saveCritical=async()=>{throw new Error("disk unavailable");};
  try {
    await assert.rejects(ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")}),e=>(e as {code?:string}).code==="AUDIT_UNAVAILABLE");
    assert.ok(ctx.store.data.pendingWrites.every(p=>p.stale||p.transactionState==="failed"));
    ctx.store.saveCritical=save;
    for (const p of ctx.store.data.pendingWrites) await assert.rejects(ctx.api.approvePendingWrite(p.id));
    assert.deepEqual(memo.tags,["to-agent"]);
  } finally {ctx.store.saveCritical=save;await ctx.store.flush();}
});

test("task v2: task lifecycle and binding require current read permission even with patch permission",async()=>{
  const ctx=fakeConfirmPlugin({agentWorkMode:"auto",agentAllowRead:false,agentAllowPatch:true});const memo=seedAgentMemo(ctx);
  try {
    await assert.rejects(ctx.api.claimAgentTask(memo.id,false,{taskRaw:cmd(0,"claim")}),e=>(e as {code?:string}).code==="OPERATION_DENIED");
    assert.deepEqual(memo.tags,["to-agent"]);
  } finally {await ctx.store.flush();}
});

test("task v2: malformed/duplicate ledger rows preserve recovery copy and block overwriting data",async()=>{
  const raw={version:1,memos:[{id:"m1",date:"2026-12-25",time:"00:00",text:"task",tags:["agent-task-review"],converted:false}],agentTasks:[{id:"m1",state:"review",revision:"broken"},{id:"m1",state:"review",revision:2}]};
  const {vault,written}=fakeVault();
  const {plugin,saved}=fakePluginWith(vault,raw);
  const store=new Store(plugin);
  await store.load();await store.save();
  assert.equal(store.isPersistenceBlocked,true);
  assert.equal(saved.length,0);
  assert.ok(store.recoveryCopyPath);
  const copy=written.find(([path])=>path===store.recoveryCopyPath);
  assert.ok(copy);
  assert.deepEqual(JSON.parse(copy[1]),raw);
  assert.equal(store.data.agentTasks?.[0].state,"uncertain");
});

test("task v2: full audit history preserves one owner terminal event without allowing further work", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const memo = seedAgentMemo(ctx);
  try {
    await ctx.api.claimAgentTask(memo.id, false, { taskRaw: cmd(0, "claim") });
    const rec = ctx.store.data.agentTasks![0];
    const seed = rec.events[0];
    for (let i = 1; i < 1000; i += 1) {
      rec.events.push({ ...seed, commandId: "prior-" + i, revision: i + 1, action: "checkpoint" });
    }
    rec.revision = 1000;
    await assert.rejects(executeTaskAction(ctx.api, "checkpoint", memo.id, undefined, false, {
      taskRaw: { ...cmd(1000, "checkpoint-full"), checkpoint: "later" },
    }));
    await executeTaskAction(ctx.api, "cancel", memo.id, undefined, true, {
      taskRaw: { revision: 1000, commandId: "owner-close", text: "Audit history full" },
    });
    const closed = ctx.store.data.agentTasks![0];
    assert.equal(closed.state, "cancelled");
    assert.equal(closed.events.length, 1001);
    assert.equal(closed.events[1000].action, "cancel");
    assert.equal(closed.events[0].commandId, seed.commandId);
    const reloaded = sanitizeLoadedData(JSON.parse(JSON.stringify(ctx.store.data)));
    assert.equal(reloaded.agentTasks?.[0]?.state, "cancelled");
    assert.equal(reloaded.agentTasks?.[0]?.events.length, 1001);
    await assert.rejects(ctx.api.claimAgentTask(memo.id, false, { taskRaw: cmd(1001, "claim-closed") }));
    await assert.rejects(executeTaskAction(ctx.api, "cancel", memo.id, undefined, true, {
      taskRaw: { revision: 1001, commandId: "owner-close-again" },
    }));
  } finally { await ctx.store.flush(); }
});
