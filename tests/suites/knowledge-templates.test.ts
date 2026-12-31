import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeConfirmPlugin } from "../helpers";
import { getLocale, setLocale } from "../../src/i18n";

const custom = { title: "A", content: "Body", template: "custom" as const, templatePath: "Templates/example.md" };

test("built-in knowledge scenarios include inputs, origin and unverified evidence", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  for (const [template, field] of [["concept", "definition"], ["research", "findings"], ["guide", "steps"], ["decision", "rationale"], ["project", "nextSteps"]] as const) {
    const r = await ctx.api.addKnowledge({ title: template, content: "body", template, sections: { [field]: "detail" }, source: "https://example.org/a#b" });
    const note = ctx.files.get(r.path)!;
    assert.match(note, new RegExp("^sediment_template: " + template + "$", "m"));
    assert.match(note, /^sediment_status: draft$/m);
    assert.match(note, /^sediment_confidence: unverified$/m);
    assert.ok(note.includes("https://example.org/a#b") && note.includes("detail") && note.includes("body"));
  }
});

test("explicit default preserves legacy output and new English notes label unknown origin", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const note = { title: "Test", content: "Body" };
  const a = await ctx.api.addKnowledge(note);
  const b = await ctx.api.addKnowledge({ ...note, template: "default" });
  assert.equal(ctx.files.get(a.path), ctx.files.get(b.path));
  const previous = getLocale();
  try {
    setLocale("en");
    const c = await ctx.api.addKnowledge({ ...note, template: "decision" });
    assert.match(ctx.files.get(c.path)!, /source not provided/i);
    assert.match(ctx.files.get(c.path)!, /AI draft/i);
    assert.match(ctx.files.get(c.path)!, /rationale/i);
  } finally { setLocale(previous); }
});

test("literal custom Markdown, one substitution pass, reviewed bytes match saved bytes", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { [custom.templatePath]: "### {{title}}\n{{content}}\nProvided: {{section:owner}}" });
  const held = await ctx.api.addKnowledge({ ...custom, content: "{{section:owner}}", sections: { owner: "$& - Ada" } });
  const expected = ctx.pendingWrites[0].after;
  assert.match(expected, /### A\n\{\{section:owner\}\}\nProvided: \$& - Ada/);
  assert.ok(!ctx.files.has(held.path));
  await ctx.api.approvePendingWrite(held.pendingId!);
  assert.equal(ctx.files.get(held.path), expected);
});

test("external template edits cannot silently change reviewed text; revoked read also prevents write", async () => {
  for (const revoke of [false, true]) {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { [custom.templatePath]: "VERSION-1 {{content}}" });
    const held = await ctx.api.addKnowledge(custom);
    if (revoke) ctx.store.settings.agentAllowRead = false;
    else ctx.files.set(custom.templatePath, "VERSION-2 {{content}}");
    await assert.rejects(ctx.api.approvePendingWrite(held.pendingId!));
    assert.ok(!ctx.files.has(held.path));
    assert.equal(ctx.pendingWrites.length, 1);
  }
});

test("custom template path and size are checked before content is read and writes are denied", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto", agentAccessMode: "allowlist", agentAllowedFolders: "Sediment,Templates" },
    { "Secret/p.md": "{{content}}", "Templates/huge.md": "x".repeat(65537) + "{{content}}" });
  for (const templatePath of ["../a.md", "/a.md", ".obsidian/x.md", "Templates//p.md", "D:/a.md", "Templates/x.txt", "Secret/p.md", "Templates/huge.md"]) {
    await assert.rejects(ctx.api.addKnowledge({ ...custom, templatePath }));
  }
  assert.equal(ctx.files.size, 2);
});

test("built-in sections reject excess, unknown and prototype keys without creating files", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  for (const sections of [{ surprise: "x" }, { definition: "X".repeat(8193) }, JSON.parse('{"__proto__":"x"}') as Record<string, string>]) {
    await assert.rejects(ctx.api.addKnowledge({ title: "A", content: "B", template: "concept", sections }));
  }
  for (const template of ["unknown", "constructor", "__proto__"]) {
    await assert.rejects(ctx.api.addKnowledge({ title: "A", content: "B", template: template as "concept" }));
  }
  assert.equal(ctx.files.size, 0);
});

test("unknown placeholders, missing content and unconsumed fields fail closed", async () => {
  for (const text of ["{{oops}} {{content}}", "No body", "{{content}}"]) {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { [custom.templatePath]: text });
    await assert.rejects(ctx.api.addKnowledge({ ...custom, sections: { owner: "owner" } }));
    assert.equal(ctx.files.size, 1);
  }
});

test("all enhanced document input including footer and heading rejects active markup", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { [custom.templatePath]: "{{content}}" });
  for (const fields of [
    { title: "<img src=x onerror=alert(1)>" }, { source: "![[Secret]]" }, { source: "<% hidden %>" },
    { content: "`$=app.vault`" }, { content: "![img](https://example.org/track)" }, { links: ["]](unsafe)"] },
  ]) await assert.rejects(ctx.api.addKnowledge({ ...custom, ...fields }));
  assert.equal(ctx.files.size, 1);
});

test("custom expansion is bounded, including UTF-8 template size", async () => {
  const utf8 = "界".repeat(22000) + "{{content}}";
  for (const pattern of [utf8, "{{content}}".repeat(60)]) {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" }, { [custom.templatePath]: pattern });
    await assert.rejects(ctx.api.addKnowledge({ ...custom, content: "x".repeat(8192) }));
    assert.equal(ctx.files.size, 1);
  }
});

test("template source hash catches edits that render identically, and tampered inputs do not land", async () => {
  for (const kind of ["source", "input"]) {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" }, { [custom.templatePath]: "{{title}} {{content}}" });
    const held = await ctx.api.addKnowledge(custom);
    if (kind === "source") ctx.files.set(custom.templatePath, "A {{content}}");
    else ctx.pendingWrites[0].request.args.input = { ...custom, content: "unreviewed text" };
    await assert.rejects(ctx.api.approvePendingWrite(held.pendingId!), (e: Error & { code?: string }) => e.code === "CONTENT_CHANGED");
    assert.equal(ctx.files.size, 1);
  }
});

test("old knowledge approvals without digest require a complete matching preview", async () => {
  for (const truncated of [true, false]) {
    const ctx = fakeConfirmPlugin({ agentWorkMode: "confirm" });
    const held = await ctx.api.addKnowledge({ title: "legacy", content: "legacy" });
    const record = ctx.pendingWrites[0];
    delete record.expectedAfterHash;
    if (truncated) {
      record.afterTruncated = true;
      await assert.rejects(ctx.api.approvePendingWrite(held.pendingId!));
      assert.ok(!ctx.files.has(held.path));
    } else {
      await ctx.api.approvePendingWrite(held.pendingId!);
      assert.equal(ctx.files.get(held.path), record.after);
    }
  }
});

test("research prose about data and software is allowed without active URI targets", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  const content = "Raw data: 32 measurements were collected.\nJavaScript: used to process the data.\nObsidian: reviewed with notes.\nData: 32 samples.\n[Source](https://example.org/data:32)\n<https://example.org/reference>";
  const r = await ctx.api.addKnowledge({ title: "Research", content, template: "research" });
  assert.ok(ctx.files.get(r.path)?.includes(content));
});

test("active URI targets remain rejected in Markdown links, references, autolinks and bare actionable URIs", async () => {
  const ctx = fakeConfirmPlugin({ agentWorkMode: "auto" });
  for (const content of [
    "[x](javascript:alert(1))",
    "[x](data:text/html,hello)",
    "[x](<vbscript:run()>)",
    "[x](obsidian://open?vault=secret)",
    "[x]: data:text/html,hello\n[x]",
    "[x]:\n  <javascript:alert(1)>\n[x]",
    "<obsidian://open?vault=secret>",
    "data:text/html;base64,PHNjcmlwdD4=",
    "obsidian://open?vault=secret",
    "[x](java&#x73;cript&colon;alert(1))",
    "[x](java&#9;script:alert(1))",
    "[x](javascript\\:alert(1))",
    "<img/onerror=alert(1)>",
  ]) {
    await assert.rejects(ctx.api.addKnowledge({ title: "Research", content, template: "research" }), /Active template syntax or transclusions are not supported/, content);
  }
  assert.equal(ctx.files.size, 0);
});
