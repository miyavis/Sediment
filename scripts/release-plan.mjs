/** Version-driven release planning and final tag publication. No force, no edits to existing releases. */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SHA = /^[a-f0-9]{40}$/;
const stable = (value) => VERSION.test(value);
function compare(a, b) {
  const x=a.split(".").map(BigInt), y=b.split(".").map(BigInt);
  for(let i=0;i<3;i++) if(x[i]!==y[i]) return x[i]>y[i]?1:-1;
  return 0;
}
function sections(text) {
  const rows = [...text.matchAll(/^##\s+\[([^\]\n]+)\][^\n]*$/gm)];
  const out = new Map();
  for (let i=0;i<rows.length;i++) {
    const name=rows[i][1];
    if (name!=="Unreleased" && !stable(name)) continue;
    if (out.has(name)) throw Error("Duplicate CHANGELOG section: "+name);
    const body=text.slice(rows[i].index+rows[i][0].length,rows[i+1]?.index??text.length).trim();
    out.set(name, body.split(/\n/).some(s=>s.trim()&&!/^\s*#/.test(s)));
  }
  return out;
}
const skip = reason => ({action:"skip",reason});

export function planRelease({event,refType,refName,inputTag,head,remoteMain,tags,releases,version,manifestVersion,changelog}) {
  if (!SHA.test(head)) throw Error("Invalid tested HEAD");
  const all = new Set(tags);
  const published = new Set(releases);
  const notes=sections(changelog);
  if (event==="push" && refType==="branch") {
    if(refName!=="main" || remoteMain!==head) return skip("Not current main; newer push has its own release run");
    if(!stable(version)||version!==manifestVersion) throw Error("package.json and manifest.json require the same numeric version");
    const first=[...notes.keys()].find(stable);
    if(first!==version||!notes.get(version)) throw Error("Current version must be the latest nonempty stable CHANGELOG section");
    const versions=[...all].map(t=>t.replace(/^v/,"")).filter(stable);
    if(versions.some(t=>compare(version,t)<=0)||published.has(version)) return skip("Version already tagged/released or not newer");
    return {action:"create",version};
  }
  const tag=event==="workflow_dispatch"?inputTag:event==="push"&&refType==="tag"?refName:"";
  if(!tag) return skip("Unsupported release event");
  if(!stable(tag)||!all.has(tag)) throw Error("Only an existing numeric release tag is accepted");
  if(published.has(tag)) return skip("Release already exists; no edits performed");
  if(!notes.get(tag)&&!(version!==tag&&notes.get("Unreleased"))) throw Error("Selected tag has no nonempty CHANGELOG section");
  return {action:"existing",version:tag};
}

export function parseRefs(text) {
  let remoteMain=null;const tags=[];
  for(const line of text.trim().split(/\r?\n/).filter(Boolean)){
    const [sha,ref]=line.split(/\s+/);
    if(!SHA.test(sha)) throw Error("Invalid remote ref SHA");
    if(ref==="refs/heads/main") remoteMain=sha;
    else if(ref.startsWith("refs/tags/")&&!ref.endsWith("^{}")) tags.push(ref.slice(10));
  }
  return {remoteMain,tags};
}

export function validateRemoteTag(text, tag, head) {
  if(!stable(tag)||!SHA.test(head)) throw Error("Invalid tag or tested HEAD");
  const refs=new Map(text.trim().split(/\r?\n/).filter(Boolean).map(x=>x.split(/\s+/).reverse()));
  const plain="refs/tags/"+tag;
  if((refs.get(plain+"^{}")??refs.get(plain))!==head) throw Error("Remote tag does not point to the tested commit");
  return true;
}

const run=(...args)=>execFileSync(args[0],args.slice(1),{encoding:"utf8"}).trim();
const json=(file)=>JSON.parse(readFileSync(file,"utf8"));
function runtime(){
  const head=run("git","rev-parse","HEAD");
  const refs=parseRefs(run("git","ls-remote","--refs","origin","refs/heads/main","refs/tags/*"));
  // No network error is treated as permission to publish. Includes drafts: never edit an existing release.
  const repository=process.env.GITHUB_REPOSITORY;
  if(!repository||!/^[-\w.]+\/[-\w.]+$/.test(repository)) throw Error("Invalid GitHub repository");
  const releases=run("gh","api","--paginate","repos/"+repository+"/releases","--jq",".[].tag_name").split(/\r?\n/).filter(Boolean);
  const data={event:process.env.EVENT,refType:process.env.REF_TYPE,refName:process.env.REF_NAME,inputTag:process.env.INPUT_TAG??"",head,...refs,releases,
    version:json("package.json").version,manifestVersion:json("manifest.json").version,changelog:readFileSync("CHANGELOG.md","utf8")};
  return {...data,plan:planRelease(data)};
}
function output(plan){
  if(!process.env.GITHUB_OUTPUT) throw Error("Missing GITHUB_OUTPUT");
  appendFileSync(process.env.GITHUB_OUTPUT,"publish="+(plan.action==="skip"?"false":"true")+"\n"+
    (plan.version?"version="+plan.version+"\naction="+plan.action+"\n":""));
  console.log(plan.reason??("Selected "+plan.version+" ("+plan.action+")"));
}
function main(){
  const phase=process.argv[2];
  const current=runtime();
  if(phase==="plan"){output(current.plan);return;}
  if(phase!=="finalize") throw Error("Usage: release-plan.mjs plan|finalize");
  const expected=process.env.EXPECTED_VERSION;
  const expectedAction=process.env.EXPECTED_ACTION;
  if(current.plan.action==="skip"){output(current.plan);return;}
  if(current.plan.version!==expected||current.plan.action!==expectedAction) throw Error("Release selection changed after validation");
  if(expectedAction==="create"){
    // No force. A concurrent tag cannot be overwritten. The workflow token does not
    // trigger a second run, so this very run publishes the tested and attested artifacts.
    run("git","push","origin",current.head+":refs/tags/"+expected);
  }
  const ref="refs/tags/"+expected;
  validateRemoteTag(run("git","ls-remote","origin",ref,ref+"^{}"),expected,current.head);
  output(current.plan);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main();
