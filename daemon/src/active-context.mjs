// SPDX-License-Identifier: Apache-2.0
// Current live TUI only. Never load a session file or follow a stored path.
import {pocketRootPath,verifyPocketRuntimeRoot,cleanPocketChildEnv} from "./pocket-layout.mjs";
import {createLiveCommands} from "./live-commands.mjs";
import {localCommandScope} from "./native-collab-consent.mjs";
import fs from "node:fs";
import path from "node:path";
import {homedir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import net from "node:net";
import {fileURLToPath,pathToFileURL} from "node:url";
import {execFile,execFileSync} from "node:child_process";
import {promisify} from "node:util";

const cli=promisify(execFile),here=fileURLToPath(import.meta.url);
const MAX_ROWS=64,MAX_ROW=4096,MAX_BYTES=32*1024,MAX_STEPS=1024;
const plain=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x,ks)=>plain(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,128}$/u.test(x);
const uuid=x=>typeof x==="string"&&x.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(x);
const hash=x=>createHash("sha256").update(x).digest("hex");
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/u.test(x);
const need=x=>{if(!x)throw Object.assign(new Error("native_context_unavailable"),{code:"native_context_unavailable"});};
const pidOK=x=>Number.isSafeInteger(x)&&x>0&&x<2**31;
const visible=x=>plain(x)&&x.hidden!==true&&x.display!==false&&(x.visibility===undefined||x.visibility==="visible")&&x.excludeFromContext!==true;
const cutText=s=>{s=s.slice(0,MAX_ROW);return /[\uD800-\uDBFF]$/u.test(s)?s.slice(0,-1):s;};
function row(entry) {
  if(!visible(entry))return null;
  let m,role;
  if(entry.type==="message"){
    m=entry.message;if(!visible(m)||m.synthetic===true||m.parentIrc!==undefined||(m.role==="user"&&m.attribution==="agent"))return null;
    if(m.role==="user"||m.role==="assistant")role=m.role;
    else if(m.role==="custom"&&m.customType==="collab-prompt"&&m.attribution==="user"&&m.display===true)role="user";
  } else if(entry.type==="custom_message"&&entry.customType==="collab-prompt"&&entry.attribution==="user"&&entry.display===true){m=entry;role="user";}
  if(!role)return null;
  let text="",truncated=false;
  function add(v,sep=""){
    if(typeof v!=="string"||v.length===0)return;
    const space=MAX_ROW-text.length;
    if(space<=0){truncated=true;return;}
    const join=text?sep:"";if(join.length+v.length>space)truncated=true;
    text+=cutText((join+v.slice(0,space)).slice(0,space));
  }
  // Use observable literal pieces of a structured user draft, not an expanded attachment.
  if(m.richText!==undefined){
    if(!Array.isArray(m.richText))return null;
    for(let i=0;i<Math.min(m.richText.length,256);i++){const p=m.richText[i];if(typeof p==="string")add(p);else if(visible(p)&&p.type==="md")add(p.data);}
    if(m.richText.length>256)truncated=true;
  } else if(typeof m.content==="string")add(m.content);
  else if(Array.isArray(m.content)){
    for(let i=0;i<Math.min(m.content.length,256);i++){const p=m.content[i];if(visible(p)&&p.type==="text")add(p.text,"\n");}
    if(m.content.length>256)truncated=true;
  }
  text=text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,"");
  return text.trim()?{row:{id:entry.id,role,text},truncated}:null;
}
// Synchronous and rooted at the *actual* leaf; an append on a side branch is not a switch.
// Return just a bounded suffix. No other root, fabricated parent, tool payload or reset is crossed.
export function projectActiveContext(manager,sessionId,retainedTree=false) {
  need(uuid(sessionId)&&manager?.getSessionId()===sessionId);
  const leaf=manager.getLeafId();need(leaf===null||id(leaf));
  let cursor=leaf,tail=null,used=256,truncated=false;const rows=[],seen=new Set();
  while(cursor!==null){
    if(seen.size>=(retainedTree===true?16384:MAX_STEPS)||rows.length>=MAX_ROWS){truncated=true;break;}
    need(id(cursor)&&!seen.has(cursor));seen.add(cursor);
    const e=manager.getEntry(cursor);
    need(plain(e)&&e.id===cursor&&(e.parentId===null||id(e.parentId))&&e.id!==e.parentId);
    if(e.type==="reset_boundary"){tail=cursor;break;}
    const shown=row(e);
    if(shown){let n=Buffer.byteLength(JSON.stringify(shown.row))+1;if(used+n>MAX_BYTES){truncated=true;break;}
      rows.push(shown.row);used+=n;truncated||=shown.truncated;}
    cursor=e.parentId;
  }
  need(manager.getSessionId()===sessionId&&manager.getLeafId()===leaf);
  return {rows:rows.reverse(),truncated,leaf,tail};
}

const opaque=x=>typeof x==="string"&&/^[a-z0-9][a-z0-9-]{7,63}$/u.test(x)&&!/^\d+$/u.test(x);
export function validLiveInput(action,value){
  if(typeof value!=="string"||value.length>2000||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)||value.trim()!==value)return false;
  switch(action){
    case "goal.set":return value.length>0;
    case "goal.budget":return value==="off"||/^[1-9]\d{0,8}$/u.test(value);
    case "autoresearch":return !/^(?:clear|--|reset)/iu.test(value);
    case "model":return uuid(value);
    case "models":case "goal.show":case "goal.pause":case "goal.resume":case "goal.drop":return value==="";
    default:return false;
  }
}
function validateCommand(q){
  need(exact(q,["v","pid","instanceId","generation","sessionId","access","check","command"])&&q.access==="control"&&q.check===null);
  const {command,...base}=q;validateQ(base);
  need(exact(command,["action","value","requestId","scope"])&&uuid(command.scope)&&uuid(command.requestId)&&validLiveInput(command.action,command.value));
}
function validateQ(q){
  need(exact(q,["v","pid","instanceId","generation","sessionId","access","check"])&&q.v===1&&pidOK(q.pid)&&
    opaque(q.instanceId)&&Number.isSafeInteger(q.generation)&&q.generation>0&&uuid(q.sessionId)&&
    (q.access==="view"||q.access==="control")&&(q.check===null||digest(q.check)));
}
function privateDir(dir){
  const uid=process.getuid(),dirs=[];need(process.platform==="linux"&&path.isAbsolute(dir)&&path.normalize(dir)===dir&&dir!=="/");
  for(let d=dir;;d=path.dirname(d)){dirs.push(d);if(d==="/")break;}
  for(const d of dirs.reverse()){const s=fs.lstatSync(d);
    need(s.isDirectory()&&(s.uid===uid||s.uid===0)&&((s.mode&0o022)===0||(d!==dir&&s.uid===0&&(s.mode&0o1000)!==0)));
    if(d===dir)need(s.uid===uid&&(s.mode&0o077)===0);
  }
}
const defaultRoot=()=>path.join(pocketRootPath(),"native-collab");
function socketPath(root,pid){
  need(pidOK(pid));if(root===defaultRoot())need(verifyPocketRuntimeRoot()===pocketRootPath());privateDir(root);
  // A PID may be reused after a crash, and two hosts may share a home mount.
  // Include kernel process start and per-boot identity; fail closed if unavailable.
  const fields=fs.readFileSync("/proc/"+pid+"/stat","utf8").split(") ").at(-1)?.trim().split(/\s+/u);
  const born=fields?.[19],boot=fs.readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();
  need(typeof born==="string"&&/^\d{1,20}$/u.test(born)&&uuid(boot));
  const f=path.join(root,"ctx-"+pid+"-"+hash(boot+":"+born).slice(0,12)+".sock");need(Buffer.byteLength(f)<=103);return f;
}
function socketStamp(f){
  privateDir(path.dirname(f));const s=fs.lstatSync(f,{bigint:true});need(s.isSocket()&&s.uid===BigInt(process.getuid())&&(s.mode&0o077n)===0n);
  return [s.dev,s.ino,s.ctimeNs].join(":");
}
async function verifyStockRoom(q){
  // Public official CLI derives registry from this TUI's environment. Revalidate
  // PID+instance+generation+session+access; never ask for or log a share link.
  let raw;try{
    const env=cleanPocketChildEnv(process.env);
    ({stdout:raw}=await cli(process.execPath,["collab","list","--json"],{env,cwd:homedir(),shell:false,encoding:"buffer",maxBuffer:1024*1024,timeout:1250,killSignal:"SIGKILL"}));
    const x=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));need(x?.version===1&&Array.isArray(x.hosts)&&x.hosts.length<=128);
    const matches=x.hosts.filter(h=>h?.instanceId===q.instanceId);
    return matches.length===1&&matches[0].pid===q.pid&&matches[0].generation===q.generation&&
      matches[0].sessionId===q.sessionId&&matches[0].relayConnected===true&&matches[0].access===q.access;
  }catch{return false;}finally{raw?.fill?.(0);}
}
function line(socket,limit,ms){
  return new Promise((resolve,reject)=>{
    const chunks=[];let bytes=0,done=false;const timer=setTimeout(bad,ms);
    const clear=()=>{clearTimeout(timer);socket.off("data",data);socket.off("error",bad);socket.off("end",bad);socket.off("close",bad);};
    function bad(){if(done)return;done=true;clear();socket.destroy();reject(new Error("unavailable"));}
    function data(b){bytes+=b.length;if(bytes>limit)return bad();
      const at=b.indexOf(10);if(at===-1){chunks.push(b);return;}if(at!==b.length-1)return bad();
      chunks.push(b.subarray(0,at));try{const val=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));done=true;clear();resolve(val);}catch{bad();}}
    socket.on("data",data);socket.on("error",bad);socket.on("end",bad);socket.on("close",bad);
  });
}
export function installContextSource(omp,{root=defaultRoot(),verifyRoom=verifyStockRoom,env=process.env,pid=process.pid}={}){
  if(typeof omp?.on!=="function"||env.OMP_POCKET_CONTEXT_OWNER_PID!==String(pid)||pid!==process.pid)return;
  let ctx=null,server=null,closed=false,epoch=0,active=0;const nonce=randomUUID();
  const execute=createLiveCommands(omp),seen=new Set();let commanding=false;
  const revoke=()=>{epoch++;ctx=null;};
  const set=(_ev,c)=>{epoch++;ctx=c?.mode==="tui"&&c?.agent?.kind==="main"&&c?.hasUI===true&&typeof c?.sessionManager?.getEntry==="function"?c:null;};
  // Never open TCP or persist a prompt. Same-owner directory and socket
  // checks are required in addition to the verified native room and phone grant.
  const activate=(e,c)=>{set(e,c);if(closed||server||!ctx)return;
    let f;try{f=socketPath(root,pid);if(fs.lstatSync(f,{throwIfNoEntry:false}))return;}catch{return;}
    const srv=net.createServer(socket=>{socket.on("error",()=>{});if(!ctx||active>=2){socket.destroy();return;}active++;
      void (async()=>{try{const q=await line(socket,10000,1500);if(q?.v===2&&exact(q,["v","pid","sessionId"])&&q.pid===pid&&uuid(q.sessionId)){
          socket.end(JSON.stringify({commandsReady:ctx?.sessionManager.getSessionId()===q.sessionId})+"\n");return;
        }
        if(q?.command)validateCommand(q);else validateQ(q);need(q.pid===pid);
        const captured=ctx,re=epoch;
        need(captured?.sessionManager.getSessionId()===q.sessionId&&await verifyRoom(q)&&captured===ctx&&re===epoch&&!closed);
        if(q.command){
          const valid=()=>!closed&&!socket.destroyed&&ctx===captured&&epoch===re&&captured.sessionManager.getSessionId()===q.sessionId&&localCommandScope()===q.command.scope;
          need(!commanding&&valid()&&seen.size<4096&&!seen.has(q.command.requestId));
          commanding=true;seen.add(q.command.requestId);
          try{
            const result=await execute(captured,q.command,valid);
            need(valid());socket.end(JSON.stringify(result)+"\n");
          }finally{commanding=false;}
          return;
        }
        const p=projectActiveContext(captured.sessionManager,q.sessionId);
        const tag=hash(JSON.stringify([nonce,re,q.pid,q.instanceId,q.generation,q.sessionId,q.access,p]));
        const r=q.check===null?{ok:true,tag,rows:p.rows,truncated:p.truncated}:{ok:q.check===tag};
        socket.end(JSON.stringify(r)+"\n");
      }catch{socket.end('{"ok":false}\n');}finally{active--;}})();
    });
    server=srv;srv.on("error",()=>{if(server===srv)server=null;});srv.listen(f,()=>{try{
      const s=fs.lstatSync(f);need(s.isSocket()&&s.uid===process.getuid());fs.chmodSync(f,0o600);socketStamp(f);srv.unref();
    }catch{srv.close();}});
  };
  omp.on("session_start",activate);
  for(const e of ["session_before_switch","session_before_branch","session_before_tree","session_before_shutdown"])omp.on(e,revoke);
  for(const e of ["session_switch","session_branch","session_tree","session_compact","session_clear"])omp.on(e,activate);
  // Do not rebind a canceled pre-transition across an unrelated stream; a
  // subsequent explicit turn can re-establish the live manager.
  omp.on("agent_start",(e,c)=>{if(!ctx&&!closed)activate(e,c);});
  omp.on("session_shutdown",()=>{revoke();closed=true;if(server){try{server.close();}catch{}server=null;}});
}
async function request(q,root,valid){
  if(q.command)validateCommand(q);else validateQ(q);const f=socketPath(root,q.pid),stamp=socketStamp(f),s=net.connect(f);s.on("error",()=>{});
  try{const response=line(s,MAX_BYTES+1400,q.command?14000:1800);s.once("connect",()=>{if(valid&&!valid()){s.destroy();return;}s.write(JSON.stringify(q)+"\n");});const x=await response;
    need(socketStamp(f)===stamp);return x;
  }finally{s.destroy();}
}
export function validateContextRows(x){
  need(exact(x,["ok","tag","rows","truncated"])&&x.ok===true&&digest(x.tag)&&typeof x.truncated==="boolean"&&Array.isArray(x.rows)&&x.rows.length<=MAX_ROWS);
  const seen=new Set();for(const r of x.rows){need(exact(r,["id","role","text"])&&id(r.id)&&!seen.has(r.id)&&(r.role==="user"||r.role==="assistant")&&
    typeof r.text==="string"&&r.text.length<=MAX_ROW&&r.text.trim().length>0);seen.add(r.id);}
  need(Buffer.byteLength(JSON.stringify(x.rows))+256<=MAX_BYTES);return x;
}
// Recheck at final single-fragment Noise handoff, after all queues. A fixed
// read-only helper enters the protected TUI socket; no peer controls the
// executable, operation, script, path, host or its environment.
export async function readActiveContext(binding,{root=defaultRoot(),executable=process.execPath}={}){
  const q={v:1,pid:binding.pid,instanceId:binding.instanceId,generation:binding.generation,sessionId:binding.sessionId,access:binding.access,check:null};
  let snap;try{snap=validateContextRows(await request(q,root));}catch{need(false);}
  const checked={...q,check:snap.tag},input=JSON.stringify(checked),expires=performance.now()+3000;
  const isFresh=()=>{try{
    if(performance.now()>expires||root!==defaultRoot()||typeof executable!=="string"||!path.isAbsolute(executable))return false;
    const b=execFileSync(executable,["--no-install",here,"--check-active-context"],{env:{...cleanPocketChildEnv(process.env),BUN_BE_BUN:"1"},
      input,encoding:"utf8",shell:false,stdio:["pipe","pipe","ignore"],timeout:550,killSignal:"SIGKILL",maxBuffer:32});
    return b==="ok\n";
  }catch{return false;}};
  return {rows:snap.rows,truncated:snap.truncated,isFresh};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href&&process.argv[2]==="--check-active-context"&&process.argv.length===3){
  try{const buf=fs.readFileSync(0);need(buf.length<=1024);const q=JSON.parse(buf.toString("utf8"));validateQ(q);need(digest(q.check));
    const r=await request(q,defaultRoot());if(exact(r,["ok"])&&r.ok===true)fs.writeSync(1,"ok\n");else process.exitCode=1;
  }catch{process.exitCode=1;}
}


export async function sendLiveCommand(binding,command,valid){
  const q={v:1,pid:binding.pid,instanceId:binding.instanceId,generation:binding.generation,
    sessionId:binding.sessionId,access:binding.access,check:null,command};
  need(valid());
  const result=await request(q,defaultRoot(),valid);
  if(valid()&&exact(result,["ok"])&&result.ok===false)
    return {status:"unsupported",text:"这间房未能处理命令。旧会话请在电脑端正常退出后用 omp -c 续接，再从手机加入。",models:[]};
  need(valid()&&exact(result,["status","text","models"])&&
    ["ok","busy","blocked","unsupported","staged"].includes(result.status)&&
    typeof result.text==="string"&&result.text.length<=2000&&Array.isArray(result.models)&&result.models.length<=64&&
    (command.action==="models"||result.models.length===0)&&
    result.models.every(m=>exact(m,["ref","label"])&&uuid(m.ref)&&typeof m.label==="string"&&m.label.length<=256));
  return result;
}


// Capability probe only. No context, model queries or command execution.
export async function probeCommandRoom({pid,sessionId}){
  let s;
  try{
    const f=socketPath(defaultRoot(),pid),stamp=socketStamp(f);
    s=net.connect(f);s.on("error",()=>{});
    const response=line(s,128,350);
    s.once("connect",()=>s.write(JSON.stringify({v:2,pid,sessionId})+"\n"));
    const r=await response;
    return socketStamp(f)===stamp && r?.commandsReady===true;
  }catch{return false;}finally{s?.destroy();}
}
