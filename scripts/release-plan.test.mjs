import test from "node:test";
import assert from "node:assert/strict";
import { planRelease, parseRefs, validateRemoteTag } from "./release-plan.mjs";

const a = "a".repeat(40), b = "b".repeat(40);
const base = {
  event: "push", refType: "branch", refName: "main", inputTag: "",
  head: a, remoteMain: a, tags: ["2.0.1", "1.9.0"], releases: ["2.0.1"],
  version: "2.0.2", manifestVersion: "2.0.2",
  changelog: "## [2.0.2] - 2026-12-25\n\n- New work\n\n## [2.0.1] - 2026-12-24\n\n- Previous\n",
};
test("main plans only the next stable version", () => {
  assert.deepEqual(planRelease(base), { action: "create", version: "2.0.2" });
});
test("ordinary pushes skip existing versions, including v-prefixed historical tags", () => {
  for (const tags of [["2.0.2"], ["v2.0.2"], ["2.1.0"]])
    assert.equal(planRelease({...base, tags}).action, "skip");
});
test("stale or non-main branch cannot create a tag", () => {
  assert.equal(planRelease({...base, remoteMain:b}).action, "skip");
  assert.equal(planRelease({...base, refName:"feature"}).action, "skip");
});
test("main refuses version mismatch, missing or empty release notes", () => {
  assert.throws(() => planRelease({...base, manifestVersion:"2.0.1"}));
  assert.throws(() => planRelease({...base, changelog:"## [2.0.1]\n- Previous"}));
  assert.throws(() => planRelease({...base, changelog:"## [2.0.2] - 2026-12-25\n\n## [2.0.1]\n- Previous"}));
});
test("duplicates and unpublished versions don't silently create conflicting release", () => {
  assert.throws(() => planRelease({...base, changelog:base.changelog+"\n## [2.0.2]\n- duplicate"}));
  assert.equal(planRelease({...base, releases:["2.0.2"]}).action, "skip");
});
test("existing numeric tag can publish or recover manually, never replace a release", () => {
  const existing={...base, refType:"tag", refName:"2.0.2", tags:["2.0.1","2.0.2"]};
  assert.deepEqual(planRelease(existing), {action:"existing",version:"2.0.2"});
  assert.equal(planRelease({...existing,releases:["2.0.2"]}).action,"skip");
  assert.deepEqual(planRelease({...existing,event:"workflow_dispatch",inputTag:"2.0.2"}),{action:"existing",version:"2.0.2"});
  assert.throws(() => planRelease({...existing,event:"workflow_dispatch",inputTag:"2.0.3"}));
  assert.throws(() => planRelease({...existing,refName:"v2.0.2"}));
});
test("manual tagged legacy source can use Unreleased, but not an empty section", () => {
  const existing={...base, refType:"tag", refName:"2.0.2", tags:["2.0.2"], version:"2.0.1",manifestVersion:"2.0.1",changelog:"## [Unreleased]\n- New\n\n## [2.0.1]\n- Prior"};
  assert.equal(planRelease(existing).action,"existing");
  assert.throws(() => planRelease({...existing,changelog:"## [Unreleased]\n\n## [2.0.1]\n- Prior"}));
});
test("remote refs and annotated tag are verified against the reviewed SHA", () => {
  assert.deepEqual(parseRefs(a+"\trefs/heads/main\n"+b+"\trefs/tags/2.0.1\n"),{remoteMain:a,tags:["2.0.1"]});
  assert.equal(validateRemoteTag(a+"\trefs/tags/2.0.2\n","2.0.2",a),true);
  assert.equal(validateRemoteTag(b+"\trefs/tags/2.0.2\n"+a+"\trefs/tags/2.0.2^{}\n","2.0.2",a),true);
  assert.throws(() => validateRemoteTag(b+"\trefs/tags/2.0.2\n","2.0.2",a));
});
