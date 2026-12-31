import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeConfirmPlugin, pendingIdOf } from "../helpers";
import { MemoManager } from "../../src/features/memo";
import { verificationItems, linkedKnowledgeTasks } from "../../src/features/knowledge-task-links";
import { DashboardView } from "../../src/views/dashboard-view";
import { renderKnowledgeTasks } from "../../src/views/dashboard/sections/knowledge-tasks";

const src = "Sediment/knowledge/subject.md", out = "Sediment/knowledge/result.md", text = "Check reading";
const note = "# Observation\n## Open questions\n- [ ] " + text + "\n## Private checklist\n- [ ] Ordinary checklist";
const cmd = (revision: number, commandId: string) => ({ revision, commandId, leaseToken: "de".repeat(32), runId: "investigator" });

test("verification sources only include explicit unchecked items, skip examples, and stop at sibling headings", () => {
  const source = ["---", "- [ ] #task yaml", "---", "# 课题", "## 待验证事项", "- [ ] 走访", "### 下一步", "- [x] 完成",
    "~~~~", "- [ ] code", "~~~", "- [ ] still code", "~~~~", "- [ ] 整理", "## 已知", "- [ ] 普通检查",
    "- [ ] 单独标记 #task", "## Open questions ##", "- [ ] inspect"].join("\r\n");
  assert.deepEqual(verificationItems(source), [{line:6,text:"走访"},{line:14,text:"整理"},{line:17,text:"单独标记 #task"},{line:19,text:"inspect"}]);
});

test("knowledge -> delegate, claim, submit, accept -> result backlinks, with real memo projection and no source checkbox edits", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"confirm", profile:"enhanced"}, {[src]:note,[out]:"Verified output"});
  ctx.plugin.memos = new MemoManager(ctx.plugin as never);
  const links = (path: string) => linkedKnowledgeTasks(path,ctx.store.data.memos,ctx.store.data.agentTasks,m => ctx.api.isReadableMemo(m),p => ctx.api.isReadablePath(p));
  try {
    assert.equal((await ctx.api.listTasks("all")).some(task => task.path === src), false);
    const held = await ctx.api.delegateTask(src,3,false,undefined,text);
    assert.ok("pending" in held); assert.equal(links(src).length,0);
    await assert.rejects(ctx.api.delegateTask(src,3));
    await ctx.api.approvePendingWrite(pendingIdOf(held as never));
    const id = ctx.store.data.memos[0].id;
    assert.equal(links(src)[0].state,"queued");
    ctx.store.settings.agentWorkMode = "auto";
    await assert.rejects(ctx.api.delegateTask(src,3));
    await ctx.api.claimAgentTask(id,false,{taskRaw:cmd(0,"claim")});
    await ctx.api.completeAgentTask(id,out,false,{taskRaw:cmd(1,"submit")});
    assert.equal(links(out)[0].sourcePath,src); assert.equal(links(src)[0].state,"review");
    await ctx.api.completeAgentTask(id,undefined,true);
    assert.equal(links(src)[0].state,"completed"); assert.equal(links(src)[0].resultPath,out);
    assert.equal(links(out)[0].state,"completed");
    assert.match(ctx.files.get(ctx.store.data.memos[0].vaultPath!)!, /#agent-done/);
    assert.equal(ctx.files.get(src),note);
    ctx.store.settings.deniedFolders = src;
    assert.deepEqual(links(out),[]);
  } finally { await ctx.store.flush(); }
});

test("knowledge delegation rereads source at approval and rejects changed text, checked items and revoked access", async () => {
  for (const variant of ["text","checked","denied"]) {
    const ctx = fakeConfirmPlugin({agentWorkMode:"confirm"}, {[src]:note});
    try {
      const held = await ctx.api.delegateTask(src,3);
      if (variant === "denied") ctx.store.settings.deniedFolders = src;
      else ctx.files.set(src, note.replace("- [ ] " + text, variant === "text" ? "- [ ] Other" : "- [x] " + text));
      await assert.rejects(ctx.api.approvePendingWrite(pendingIdOf(held as never)));
      assert.equal(ctx.store.data.memos.length,0);
    } finally { await ctx.store.flush(); }
  }
});

test("automatic knowledge delegation rejects stale clicks, hidden notes, checked items and duplicates", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"auto"}, {[src]:note,["Sediment/knowledge/Templates/test.md"]:note});
  try {
    await assert.rejects(ctx.api.delegateTask(src,3,false,undefined,"old selection"));
    await assert.rejects(ctx.api.delegateTask(src,5,false,undefined,"Ordinary checklist"));
    await assert.rejects(ctx.api.delegateTask("Sediment/knowledge/Templates/test.md",3,false,undefined,text));
    ctx.files.set(src,note.replace("[ ]","[x]"));
    await assert.rejects(ctx.api.delegateTask(src,3));
    ctx.files.set(src,note);
    const attempts = await Promise.allSettled([ctx.api.delegateTask(src,3),ctx.api.delegateTask(src,3)]);
    assert.equal(attempts.filter(result => result.status === "fulfilled").length,1);
    assert.equal(ctx.store.data.memos.length,1);
  } finally { await ctx.store.flush(); }
});

// Minimal host elements: only controls exercised by this expanded knowledge card.
class TestElement {
  children: TestElement[] = []; open = false; disabled = false; onclick?: () => void; ontoggle?: () => void;
  constructor(readonly tag = "div", readonly text = "") {}
  createEl(tag: string, opts?: {text?:string}) { const el = new TestElement(tag, opts?.text); this.children.push(el); return el; }
  createDiv(opts?: {text?:string}) { return this.createEl("div",opts); }
  createSpan(opts?: {text?:string}) { return this.createEl("span",opts); }
  empty() { this.children = []; }
  all(): TestElement[] { return [this,...this.children.flatMap(el => el.all())]; }
}

test("rendered knowledge card performs opt-in delegation and displays pending approval without double-queuing", async () => {
  const ctx = fakeConfirmPlugin({profile:"enhanced",agentWorkMode:"confirm"}, {[src]:note});
  ctx.plugin.agentApi = ctx.api;
  try {
    const root = new TestElement();
    renderKnowledgeTasks({plugin:ctx.plugin} as never,root as never,src);
    const details = root.all().find(el => el.tag === "details")!;
    assert.ok(details); assert.equal(root.all().some(el => el.text === text),false);
    details.open = true; details.ontoggle!(); await new Promise(resolve => setImmediate(resolve));
    root.all().find(el => el.tag === "button")!.onclick!();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.store.data.pendingWrites.length,1); assert.equal(ctx.store.data.memos.length,0);
    const pending = root.all().find(el => el.tag === "button")!;
    assert.equal(pending.disabled,true);
    pending.onclick!(); assert.equal(ctx.store.data.pendingWrites.length,1);
    ctx.store.settings.profile = "simple"; const off = new TestElement();
    renderKnowledgeTasks({plugin:ctx.plugin} as never,off as never,src);
    assert.equal(off.children.length,0);
  } finally { await ctx.store.flush(); }
});

test("ambiguous identical checkboxes and fenced examples are not valid delegations; a real task may coexist with a literal example", async () => {
  const ctx = fakeConfirmPlugin({agentWorkMode:"auto"}, {[src]:note+"\n- [ ] "+text, "notes/sample.md":"#task\n~~~markdown\n- [ ] example\n~~~"});
  try {
    await assert.rejects(ctx.api.delegateTask(src,3));
    await assert.rejects(ctx.api.delegateTask("notes/sample.md",3));
    ctx.files.set(src,note+"\n~~~markdown\n- [ ] "+text+"\n~~~");
    const task = await ctx.api.delegateTask(src,3);
    assert.ok("id" in task);
    await ctx.api.claimAgentTask(task.id,false,{taskRaw:cmd(0,"claim-with-example")});
  } finally { await ctx.store.flush(); }
});

test("legacy links are labelled historical; current receipts never revive stale memo paths or expose denied results", () => {
  const memo = {id:"old",date:"2026-10-01",time:"08:00",text,tags:["agent-done"],converted:true,sourcePath:src,resultPath:out};
  assert.equal(linkedKnowledgeTasks(out,[memo],[],()=>true,()=>true)[0].legacy,true);
  const record = {id:memo.id,state:"queued" as const,sourceHash:"0".repeat(64),revision:4,events:[]};
  assert.deepEqual(linkedKnowledgeTasks(out,[memo],[record],()=>true,()=>true),[]);
  assert.deepEqual(linkedKnowledgeTasks(src,[memo],[{...record,state:"review",artifact:{path:out,hash:"1".repeat(64)}}],()=>true,p=>p!==out),[]);
});

test("opening the task source jumps to its unique current checkbox, never the old line or an invented note", async () => {
  let buffer = "inserted\n~~~\n- [ ] " + text + "\n~~~\n- [ ] " + text, exists = true, opens = 0;
  const cursor: number[] = [], file = {path:src};
  const view = {plugin:{app:{vault:{getFileByPath:() => exists ? file : null},workspace:{
    getLeaf:() => ({openFile:() => {opens++;}}),activeEditor:{file,editor:{getValue:() => buffer,setCursor:(pos:{line:number}) => cursor.push(pos.line)}}}}}};
  const open = () => DashboardView.prototype.openTaskSource.call(view as never, src, text);
  await open(); assert.deepEqual(cursor,[4]);
  buffer += "\n- [ ] " + text; await open(); assert.deepEqual(cursor,[4]);
  exists = false; await open(); assert.equal(opens,2);
});

test("upgrading 2.0.4 pending delegations retains source validation but ordinary linked memos do not become tasks", async () => {
  for (const changed of [false,true]) {
    const path = "notes/legacy.md", original = "- [ ] " + text + " #task";
    const ctx = fakeConfirmPlugin({agentWorkMode:"confirm"}, {[path]:original});
    try {
      const id = pendingIdOf(await ctx.api.delegateTask(path,1) as never);
      const held = ctx.store.data.pendingWrites.find(p=>p.id === id)!;
      delete held.request.args.delegated; delete held.request.args.verificationOnly;
      assert.equal(held.tool,"delegate_task"); assert.equal(held.request.kind,"memo");
      if (changed) {
        ctx.files.set(path,"- [ ] different #task");
        await assert.rejects(ctx.api.approvePendingWrite(id));
        assert.equal(ctx.store.data.memos.length,0);
      } else {
        await ctx.api.approvePendingWrite(id);
        assert.equal(ctx.store.data.memos[0].text,text+" #task");
      }
      // Same request kind and source location; a manually captured memo need not match checkbox text.
      const ordinary = pendingIdOf(await ctx.api.addMemo("Field note", ["reference"], path,1) as never);
      await ctx.api.approvePendingWrite(ordinary);
      assert.deepEqual(ctx.store.data.memos.at(-1)!.tags,["reference"]);
    } finally { await ctx.store.flush(); }
  }
});
