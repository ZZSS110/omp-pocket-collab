// SPDX-License-Identifier: Apache-2.0
// Read-only projection of the default, local-owner OMP 19.4.9 archive. No
// model, shell, RPC session, TUI, takeover, cwd lookup, blob access or writer.
import * as fs from "node:fs";
import * as path from "node:path";
import { homedir } from "node:os";
import { createHmac,randomBytes } from "node:crypto";
import { execFile,execFileSync } from "node:child_process";

const PAGE=25, LINES=30, TEXT=8192, WIRE=64*1024, MAX_FILE=32*1024*1024,
  MAX_ENTRIES=65536, MAX_SCAN=16384, MAX_CANDIDATES=4096, MAX_DIRS=1024, TTL=240000;
const plain=x=>x&&typeof x==="object"&&!Array.isArray(x);
const token=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{32}$/.test(x);
const uuidRx="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const fileRE=new RegExp("^(?:\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)_("+uuidRx+")\\.jsonl$");
const idRE=/^[a-zA-Z0-9_-]{1,128}$/;
const own=(o,k)=>Object.hasOwn(o,k);
function fail(code){throw Object.assign(new Error(code),{code});}
function ok(q,code="native_history_stale"){if(!q)fail(code);}
const now=()=>performance.now();
const compact=v=>Buffer.byteLength(JSON.stringify(v));
const enc=(role,text)=>({role,text});
const redact="[已省略可能含路径、命令或凭据的内容]";
const hiddenLine=line=>/(?:^|\s)[~.]?\/(?:[^\s/]+)|[a-z]:[\\/]|(?:https?|wss?|file|ssh):\/\/|(?:bearer\s+[a-z0-9._~+/-]{8,}|(?:api[ _-]?key|password|passwd|token|secret|密码|密钥|口令)\s*[:=：]|-----BEGIN[^\n]*PRIVATE KEY|\b(?:sk|ghp|github_pat|rc)[-_][a-z0-9._-]{12,})|^\s*(?:\$ |# |PS>|(?:sudo|ssh|curl|wget|git|bash|sh|python3?|node|npm|chmod|cat|ls|cd|docker)\b|[!/][a-z_])|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/iu.test(line);
export function textProjection(text){
  // Best-effort visible-text minimization, not a universal DLP filter. Do not
  // stream images/tool params/history dumps or try to dereference markup.
  const lines=text.replace(/\r\n?/g,"\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,"").split("\n");
  let fence=false,pem=false;const out=[];
  for(const raw of lines){
    const delimiter=/^\s*(?:`{3,}|~{3,})/.test(raw);
    const begins=/-----BEGIN[^\n]*PRIVATE KEY/i.test(raw),ends=/-----END[^\n]*PRIVATE KEY/i.test(raw);
    if(begins)pem=true;
    if(delimiter||fence||pem||hiddenLine(raw)){if(out.at(-1)!==redact)out.push(redact);}
    else out.push(raw);
    if(delimiter)fence=!fence;if(ends)pem=false;
  }
  return out.join("\n").trim();
}
function publicTitle(v){
  if(typeof v!=="string")return "已保存的会话";
  const title=v.trim().replace(/\s+/gu," ");
  return title.length>0&&title.length<=80&&!hiddenLine(title)&&!/[\\/]/.test(title)&&/^[\p{L}\p{N}\p{M} .,_()\-，。！？、：；【】（）]+$/u.test(title)?title:"已保存的会话";
}
function dir(pathname,leaf=false){
  ok(process.platform==="linux"&&typeof process.getuid==="function"&&path.isAbsolute(pathname)&&path.normalize(pathname)===pathname,"native_history_unavailable");
  const me=process.getuid(),chain=[];for(let x=pathname;;x=path.dirname(x)){chain.push(x);if(x===path.dirname(x))break;}
  for(const x of chain.reverse()){
    const s=fs.lstatSync(x);ok(s.isDirectory()&&(s.uid===me||s.uid===0)&&
       ((s.mode&0o022)===0||(x!==pathname&&s.uid===0&&!!(s.mode&0o1000)))&&(!leaf||x!==pathname||s.uid===me));
  }
}
function stamp(s){return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(":");}
function meta(s){ok(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&(s.mode&0o022n)===0n&&s.size>0n);}
function info(p){dir(path.dirname(p),true);const s=fs.lstatSync(p,{bigint:true});meta(s);return s;}
function same(r){try{return stamp(info(r.file))===r.tag;}catch{return false;}}
async function getBytes(r,max,{prefix=false}={}){
  // The opened inode, not a caller-supplied pathname, is the sole byte source.
  ok(same(r));let fd;try{
    fd=await fs.promises.open(r.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const s=await fd.stat({bigint:true});meta(s);ok(stamp(s)===r.tag);
    if(!prefix)ok(s.size<=BigInt(max),"native_history_limit");
    const n=Math.min(Number(s.size),max),b=Buffer.alloc(n);let ix=0;
    while(ix<n){const got=(await fd.read(b,ix,n-ix,ix)).bytesRead;if(!got)break;ix+=got;}
    ok(ix===n&&stamp(await fd.stat({bigint:true}))===r.tag&&same(r));
    return b;
  }finally{await fd?.close();}
}
function header(lines,r){
  let i=0,title,h;try{h=JSON.parse(lines[i++]);if(h?.type==="title"){
    ok(h.v===1&&typeof h.title==="string"&&typeof h.pad==="string"&&typeof h.updatedAt==="string","native_history_format");
    title=h.title;h=JSON.parse(lines[i++]);
  }}catch{fail("native_history_format");}
  // Reject a dangling/foreign/relocated identity and all app-private and guest/subagent source classes.
  ok(plain(h)&&h.type==="session"&&h.version===3&&h.id===r.id&&typeof h.cwd==="string"&&path.isAbsolute(h.cwd)&&
    !h.cwd.split(/[\\/]/u).some(s=>s.startsWith("."))&&!own(h,"origin")&&(!own(h,"forkTrigger")||["fork","rewind","edit","retry"].includes(h.forkTrigger)),
    "native_history_format");
  return {start:i,cwd:h.cwd,title:publicTitle(title??h.title)};
}
function project(b,r){
  let raw;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(b);}catch{fail("native_history_format");}
  const lines=raw.split("\n");if(lines.at(-1)==="")lines.pop();
  ok(lines.length<=MAX_ENTRIES,"native_history_limit"); const {start}=header(lines,r),nodes=new Map();let last;
  for(let i=start;i<lines.length;i++){
    let o;try{o=JSON.parse(lines[i]);}catch{fail("native_history_format");}
    ok(plain(o)&&typeof o.type==="string"&&o.type!=="session"&&o.type!=="title"&&typeof o.id==="string"&&idRE.test(o.id)&&!nodes.has(o.id)&&
     (o.parentId===null||(typeof o.parentId==="string"&&nodes.has(o.parentId)))&&
     (!own(o,"activeLeafId")||o.activeLeafId===null||o.activeLeafId===o.id||nodes.has(o.activeLeafId)), "native_history_format");
    // Drop all hidden fields as each line is parsed. Pure visible two-role text only.
    let role,text;
    if(o.type==="message"&&plain(o.message)&&["user","assistant"].includes(o.message.role)&&
      o.message.display!==false&&o.message.hidden!==true&&o.message.visibility!=="hidden"&&o.display!==false&&o.hidden!==true){
      role=o.message.role;const c=o.message.content;
      if(typeof c==="string")text=c;
      else if(Array.isArray(c))text=c.filter(p=>plain(p)&&p.type==="text"&&typeof p.text==="string"&&p.hidden!==true&&p.display!==false&&p.visibility!=="hidden").map(p=>p.text).join("\n");
    }
    last={id:o.id,parent:o.parentId,leaf:own(o,"activeLeafId")?o.activeLeafId:o.id,reset:o.type==="reset_boundary"||o.type==="compaction",role,text};
    nodes.set(o.id,last);
  }
  // 19.4.9: the last selected activeLeafId (including null) overrides the
  // physical last entry. A conservative projection starts after reset/compact;
  // it never revives a different branch or the pre-clear/hidden history.
  const stack=[];for(let e=nodes.get(last?.leaf);e&&!e.reset;e=nodes.get(e.parent)){if(typeof e.text==="string"&&e.text.length)stack.push(e);}
  const result=[];for(const e of stack.reverse()){
    const text=textProjection(e.text);for(let i=0;i<text.length;){
      let end=Math.min(i+TEXT,text.length);if(end<text.length&&/[\uD800-\uDBFF]/u.test(text[end-1]))end--;
      result.push(enc(e.role,text.slice(i,end)));i=end;
    }
  }
  return result;
}
async function collect(root){
  const rows=[],dups=new Set(),seen=new Set();let inspected=0,groups=0;
  try{dir(root,true);}catch(e){if(e?.code==="ENOENT")return [];throw e;}
  const top=await fs.promises.opendir(root);
  for await(const d of top){
    ok(++inspected<=MAX_SCAN&&groups<=MAX_DIRS,"native_history_limit");
    if(!d.isDirectory()||d.name[0]==="."||d.name.length>240)continue;
    const project=path.join(root,d.name);let children;
    try{dir(project,true);children=await fs.promises.opendir(project);}catch{continue;}
    groups++;
    for await(const f of children){
      ok(++inspected<=MAX_SCAN,"native_history_limit");
      const m=f.isFile()&&fileRE.exec(f.name);if(!m)continue;
      const file=path.join(project,f.name);let st;
      try{st=info(file);}catch{continue;}
      if(seen.has(m[1]))dups.add(m[1]);seen.add(m[1]);
      const updatedAt=Number(st.mtimeNs/1000000n);if(!Number.isSafeInteger(updatedAt)||updatedAt<0)continue;
      rows.push({file,id:m[1],tag:stamp(st),updatedAt});
      ok(rows.length<=MAX_CANDIDATES,"native_history_limit");
    }
  }
  return rows.filter(r=>!dups.has(r.id)).sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
}
function leaseArgs(executable,ids){
  // This pinned command ONLY observes OFD + legacy socket ownership; no start,
  // writer reservation, project startup or lsof heuristics. Inputs are UUIDs
  // from canonical top-level filenames, not accepted from a remote phone.
  const env={};for(const k of ["HOME","PATH","LANG","LC_ALL","TMPDIR","XDG_CONFIG_HOME","XDG_STATE_HOME","XDG_DATA_HOME","XDG_CACHE_HOME","OMP_PROFILE","PI_PROFILE","PI_CODING_AGENT_DIR","PI_CONFIG_DIR","PI_TEST_SESSION_OWNERS_DIR"])
    if(typeof process.env[k]==="string")env[k]=process.env[k];
  return [executable,["session","lease","--json","--",...ids],{shell:false,cwd:homedir(),env,windowsHide:true,maxBuffer:65536}];
}
async function cliLeases(executable,ids){
  const [file,args,opts]=leaseArgs(executable,ids);
  const raw=await new Promise((resolve,reject)=>execFile(file,args,
    {...opts,timeout:6000},(e,out)=>e?reject(e):resolve(out)));
  return JSON.parse(raw);
}
// The pinned transport's last pre-encryption callback is deliberately synchronous.
// Rechecking a maximum of 25 ids in one short, bounded official *read-only* probe
// avoids delivering even a previously frozen page after its source is reopened
// without writing (inode/ctime cannot detect mere acquisition of an owner lock).
function cliLeasesNow(executable,ids){
  const [file,args,opts]=leaseArgs(executable,ids);
  return JSON.parse(execFileSync(file,args,{...opts,timeout:1500,killSignal:"SIGKILL",encoding:"utf8",stdio:["ignore","pipe","ignore"]}));
}
// A display key is stable only within the current local history grant.
// Reads/resume still require an issued reference and a fresh per-connection revision.
export function historyDisplayKey(scope,id){
  if(typeof scope!=="string"||typeof id!=="string"||!new RegExp("^"+uuidRx+"$").test(scope)||!new RegExp("^"+uuidRx+"$").test(id))return null;
  return createHmac("sha256",scope).update("pocket-label-v1:"+id).digest("base64url").slice(0,32);
}
export function createNativeSavedHistory(options={}){
  const {root,executable,probe=ids=>cliLeases(executable,ids),probeNow=ids=>cliLeasesNow(executable,ids),clock=now}=options;
  if(!Object.hasOwn(options,"probe")&&!Object.hasOwn(options,"probeNow")){
    ok(root===path.join(homedir(),".omp","agent","sessions"),"native_history_unavailable");
    // Unknown/custom profiles aren't a reason to inspect an old leftover default archive.
    ok(!process.env.OMP_PROFILE&&!process.env.PI_PROFILE&&
      (!process.env.PI_CONFIG_DIR||process.env.PI_CONFIG_DIR===".omp")&&
      (!process.env.PI_CODING_AGENT_DIR||process.env.PI_CODING_AGENT_DIR===path.join(homedir(),".omp","agent"))&&
      !process.env.PI_CODING_AGENT_SESSION_DIR&&!process.env.PI_TEST_SESSION_OWNERS_DIR,"native_history_unavailable");
    const migrated=process.env.XDG_DATA_HOME&&path.join(process.env.XDG_DATA_HOME,"omp");
    ok(!migrated||path.isAbsolute(migrated)&&!fs.existsSync(migrated),"native_history_unavailable");
  }
  ok(typeof root==="string"&&path.isAbsolute(root)&&path.normalize(root)===root&&typeof executable==="string"&&path.isAbsolute(executable)&&typeof probe==="function"&&typeof probeNow==="function","native_history_unavailable");
  // 'probe' and 'root' are trusted host constructor arguments and are not
  // replaceable through params. The plugin chooses ONLY the default OMP root.
  const key=randomBytes(32),mac=(kind,...args)=>createHmac("sha256",key).update(JSON.stringify([kind,...args])).digest("base64url").slice(0,32);
  let snapshot=null;const known=new Map(),cursors=new Map();
  function freshness(){const t=clock();for(const [k,r] of known)if(r.until<=t)known.delete(k);for(const [k,r] of cursors)if(r.until<=t)cursors.delete(k);}
  function pageToken(kind,scope,offset,until){const str=mac("p",kind,scope,offset);if(cursors.size>=512&&!cursors.has(str))cursors.delete(cursors.keys().next().value);
    cursors.set(str,{kind,scope,offset,until});return str;}
  function cursorOffset(cursor,kind,scope){const p=cursors.get(cursor);ok(p&&p.until>clock()&&p.kind===kind&&p.scope===scope);return p.offset;}
  async function probeFree(rows,approved,held=null){
    ok(approved(),"native_rpc_denied");if(!rows.length)return new Set();
    const ids=rows.map(r=>r.id);let data;try{data=await probe(ids);}catch{fail("native_history_lease_unknown");}
    ok(approved(),"native_rpc_denied");
    ok(plain(data)&&Object.keys(data).length===2&&Array.isArray(data.held)&&Array.isArray(data.unknown),"native_history_lease_unknown");
    const blocked=[...data.held,...data.unknown];ok(blocked.length<=ids.length&&new Set(blocked).size===blocked.length&&blocked.every(v=>ids.includes(v)),"native_history_lease_unknown");
    if(data.unknown.length&&blocked.length===ids.length)fail("native_history_lease_unknown");
    if(held)for(const id of data.held)held.add(id);
    const deny=new Set(blocked);return new Set(ids.filter(v=>!deny.has(v)));
  }
  function idleRightNow(records){
    if(!records.length)return true;
    try{const v=probeNow(records.map(r=>r.id));
      return plain(v)&&Object.keys(v).length===2&&Array.isArray(v.held)&&!v.held.length&&Array.isArray(v.unknown)&&!v.unknown.length;
    }catch{return false;}
  }
  async function list(params,approved,workspaceCwd=null){
    freshness();ok(approved(),"native_rpc_denied");
    if(!params.cursor||!snapshot||snapshot.until<=clock()){ok(!params.cursor);let rows;
      try{rows=await collect(root);}catch(e){if(e?.code==="native_history_limit")throw e;fail("native_history_unavailable");}
      ok(approved(),"native_rpc_denied");snapshot={rows,id:randomBytes(24).toString("base64url"),until:clock()+TTL};}
    const snap=snapshot;let index=params.cursor?cursorOffset(params.cursor,"list",snap.id):0;
    const directory=params.directory===true,accumulated=[];let scanned=0;
    while(index<snap.rows.length&&accumulated.length<PAGE&&scanned<96){
      const batch=snap.rows.slice(index,index+Math.min(96-scanned,Math.max(PAGE,40))),held=new Set(),free=await probeFree(batch,approved,held);
      for(const r of batch){
        index++;scanned++;
        if(!free.has(r.id)){
          // A locked journal may be changing. List its occupancy without opening
          // the file or issuing a readable reference, even if its owner exits.
          if(directory&&held.has(r.id))accumulated.push({...r,title:"桌面会话 · 使用中",state:"busy"});
          if(accumulated.length===PAGE)break;
          continue;
        }
        let title,state="readonly",cwdStamp;
        try{ok(approved(),"native_rpc_denied");const b=await getBytes(r,65536,{prefix:true});
          const s=b.toString("utf8"),end=s.lastIndexOf("\n");ok(end>=0,"native_history_format");
          const info=header(s.slice(0,end).split("\n"),r);
          cwdStamp=workspaceCwd?.(info.cwd);
          if(cwdStamp&&["4","7"].includes(r.id[14])&&info.start===2)state="resumable";
          if(params.recent===true&&state!=="resumable")continue;
          title=info.title;
        }catch(e){if(e?.code==="native_rpc_denied")throw e;continue;}
        accumulated.push({...r,title,state,cwdStamp});if(accumulated.length===PAGE)break;
      }
    }
    const final=await probeFree(accumulated.filter(r=>r.state!=="busy"),approved);
    const offered=accumulated.filter(r=>r.state==="busy"||final.has(r.id)&&same(r)),refs=[];
    const readable=offered.filter(r=>r.state!=="busy");
    for(const r of offered){
      if(r.state==="busy"){
        refs.push({ref:historyDisplayKey(options.displayScope,r.id)??mac("busy",r.file,r.id),revision:mac("busy-revision",r.tag),title:r.title,updatedAt:r.updatedAt,state:"busy"});continue;
      }
      const ref=(directory?historyDisplayKey(options.displayScope,r.id):null)??mac("ref",r.file,r.id),revision=mac("revision",r.file,r.tag);
      if(known.size>=MAX_CANDIDATES&&!known.has(ref))known.delete(known.keys().next().value);
      known.set(ref,{...r,ref,revision,until:snap.until});refs.push({ref,revision,title:r.title,updatedAt:r.updatedAt,...(directory?{state:r.state}:{})});
    }
    const expires=clock()+2500;
    const fresh=()=>clock()<expires&&snapshot===snap&&snap.until>clock()&&readable.every(same);
    const guard=()=>fresh()&&idleRightNow(readable)&&fresh();
    return {value:{version:1,archives:refs,next:index<snap.rows.length?pageToken("list",snap.id,index,snap.until):null},fresh,guard};
  }
  async function read({ref,revision,cursor},approved){
    freshness();ok(token(ref)&&token(revision));const r=known.get(ref);
    ok(r&&r.revision===revision&&r.until>clock()&&same(r));ok(approved(),"native_rpc_denied");
    const scope=ref+":"+revision;const asked=cursor?cursorOffset(cursor,"read",scope):null;
    const first=await probeFree([r],approved);ok(first.has(r.id));
    let data;try{data=await getBytes(r,MAX_FILE);}catch(e){if(e?.code==="native_history_limit")throw e;fail("native_history_stale");}
    ok(approved(),"native_rpc_denied");let rows;
    try{rows=project(data,r);}finally{data.fill(0);}
    const final=await probeFree([r],approved);ok(final.has(r.id)&&same(r));
    let end=asked??rows.length;
    ok(end<=rows.length);let start=end,bytes=512;
    while(start>0 && end-start<LINES && bytes+compact(rows[start-1])+2<=WIRE){bytes+=compact(rows[start-1])+2;start--;}
    const expires=clock()+2500;
    const fresh=()=>clock()<expires&&known.get(ref)===r&&r.until>clock()&&same(r);
    return {value:{version:1,ref,revision,rows:rows.slice(start,end),next:start>0?pageToken("read",scope,start,r.until):null},
      fresh,guard:()=>fresh()&&idleRightNow([r])&&fresh()};
  }
  // Only the connection's own book can resolve an opaque selection. Never serialize this value.
  async function resolveForResume({ref,revision},approved){
    const preview=await read({ref,revision},approved),r=known.get(ref);
    const fresh=()=>approved()&&known.get(ref)===r&&clock()<r.until&&same(r);
    ok(preview.guard()&&fresh());
    const data=await getBytes(r,MAX_FILE);
    try{ok(fresh());return {file:r.file,id:r.id,cwdStamp:r.cwdStamp,data,fresh,approved};}
    catch(e){data.fill(0);throw e;}
  }
  return Object.freeze({list,read,resolveForResume});
}
