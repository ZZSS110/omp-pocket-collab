// SPDX-License-Identifier: Apache-2.0
// Host-only factory. No IPC here accepts a command name, path, argv, PID, program, approval or URL from a phone.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {RpcSession} from './rpc-session.mjs';
import {projectActiveContext} from './active-context.mjs';
import {pinFreshWorkspace,bindRetainedOwner} from './pocket-owned-observer.mjs';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const need=(x,code='native_owned_not_ready')=>{if(!x)fail(code);};
const sessionUuid=s=>uuid(s)||typeof s==='string'&&s[14]==='7'&&uuid(s.slice(0,14)+'4'+s.slice(15));
const uuid=x=>typeof x==='string'&&x.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(x);
const text=x=>typeof x==='string'&&x.trim()!==''&&Buffer.byteLength(x,'utf8')<=65536&&!/[\x00\x1b]/u.test(x)&&!/^[!/]/u.test(x.trimStart());
const readMethods=new Set(['get_state','get_messages','get_tree']);
const acceptedChildren=new WeakSet();
// Local grant validation is rechecked in front of every effect and after every asynchronous boundary.
// In particular an existing terminal, a discoverable OMP PID, or a recorded old PID can never be injected here.
export async function createPocketWorker({workspace,sessionDir,ownersDir,omp,planned,authority,standing,mark=()=>{}}){
 need(typeof authority==='function' && authority()===true && typeof standing==='function' && standing()===true && uuid(planned));
 const program=fs.realpathSync(process.execPath);
 // Must run inside locally elected stock OMP embedded Bun; never spawn a PATH name or forwarded exe.
 need(process.versions.bun && fs.realpathSync(omp)===program,'native_owned_stock_only');
 const root=pinFreshWorkspace({sessionDir,cwd:workspace});
 const rpc=new RpcSession({cwd:workspace,ompBin:program,sessionDir,extraArgs:['--no-tools','--no-pty','--approval-mode','always-ask'],autoApprove:false});
 let returned=false;
 try{
  need(authority()===true);
  mark("fresh-spawn");await rpc.start();mark("fresh-rpc-ready");
  const proc=rpc.child;
  need(authority()===true&&proc?.spawnfile===program);
  const read=async(c,kind)=>{need(authority()===true&&c===rpc.child&&!rpc.closed&&readMethods.has(kind));const d=await rpc.request(kind,{},8000);need(authority()===true&&d.command===kind&&d.success===true);return d.data;};
  const blank=root.bind({child:proc,executable:program,ownersDir,readRpc:read});
  await blank.recognizeInitialBlank(planned);mark("fresh-source-confirmed-empty");
  // new_session is a destructive reset on arbitrary managers. This is the only call,
  // only on our newly spawned, proven-empty child and our exclusive empty directory.
  need(authority()===true&&proc===rpc.child&&!rpc.closed);
  const ack=await rpc.request('new_session',{sessionId:planned},25000);
  need(ack.command==='new_session'&&ack.success===true&&authority()===true);mark('new-session-confirmed');
  const observed=await blank.observeAfterExplicitNew(planned,ack.data);
  mark(observed.liveChildHeldExactOfd?'blank-observed-with-stock-lock':'blank-observed-without-stock-lock');need(observed.persistedBlank&&observed.liveChildHeldExactOfd);
  const current=await read(proc,'get_state'), filename=current.sessionFile;
  need(current.sessionId===planned&&typeof filename==='string'&&path.dirname(filename)===sessionDir);
  const proof=bindRetainedOwner({child:proc,executable:program,ownersDir,sid:planned,filename,cwd:workspace});
  const handle=makeHandle({rpc,proc,proof,planned,filename,authority:standing});
  need(authority()===true&&proof.current());returned=true;return handle;
 }catch(e){if(typeof e.code==='string'&&/^[a-zA-Z_-]{1,55}$/u.test(e.code))mark('fresh:'+e.code);fail('native_owned_not_ready');}
 finally{root.close();if(!returned){try{await rpc.close();}catch{}}}
}

// Shared, handle-local swap. This helper cannot construct a stock worker or a lease proof.
export async function swapDesktopSeat({old,next,allow,holds,state,commit}){
 need(holds(old)&&old.channel!==next&&next.current()&&allow());
 const current=await state();need(current.isStreaming===false&&current.isSettled===true,'native_owned_busy');
 need(holds(old)&&next.current()&&allow());return commit(Object.freeze({channel:next,nonce:randomUUID()}));
}
function makeHandle({rpc,proc,proof,planned,filename,authority}){
 let lease=null, closed=false, action=false;const spent=new Map();
 const generation=randomUUID();const models=new Map(),changes=new Map();let catalogOwner=null;
 const live=()=>!closed&&!rpc.closed&&rpc.child===proc&&authority()===true&&proof.current();
 const state=async()=>{need(live());const out=await rpc.request('get_state',{},8000),v=out.data;
 need(live()&&out.success===true&&out.command==='get_state'&&v?.sessionId===planned&&v.sessionFile===filename&&Array.isArray(v.dumpTools)&&v.dumpTools.every(t=>t?.name==='goal')&&v.dumpTools.length<=1);
 return {isStreaming:v.isStreaming,isSettled:v.isSettled,model:v.model,goal:v.goal};};
 function holds(t){return t!=null&&lease===t&&t.channel?.current()===true&&live();}
 const obj=Object.freeze({
  current:live,holdsWriter:holds,
  async transferDesktop(old,next,allow){
    need(holds(old)&&next!==old.channel&&typeof next.current==="function"&&next.current()&&allow());
    need(!action,'native_owned_busy');action=true;
    try{return await swapDesktopSeat({old,next,allow,holds,state,commit:t=>(lease=t)});
    }finally{action=false;}
  },
  get sessionId(){return planned;},get generation(){return generation;},
  get file(){return filename;}, // local ledger only; never returned directly by any route
  async inspect(){await state();return {sessionId:planned,generation};},
  async checkpoint(t){need(holds(t)&&!action);await state();need(holds(t));const rr=await rpc.request('get_tree',{},8000);
   need(holds(t)&&rr.command==='get_tree'&&rr.success===true);const p=ownedProjection(rr.data,planned);return {leaf:p.leaf,rendered:p.rendered};},
  async read(valid){need(valid());await state();need(valid()&&live());
   const parse=async()=>{const rr=await rpc.request('get_tree',{},8000);need(rr.success===true&&rr.command==='get_tree'&&valid()&&live());return ownedProjection(rr.data,planned);};
   const a=await parse();await state();const b=await parse();need(valid()&&live()&&a.stamp===b.stamp,'native_owned_stale');return b.dto;},

  // Phone channel is an authenticated object reference supplied by the route, NOT a JSON id.
  async claim(channel,{takeover=false,expectedGeneration}={}){
    need(channel!==null&&typeof channel==='object'&&typeof channel.current==='function'&&channel.current()===true&&expectedGeneration===generation);
    await state();
    need(channel.current()===true);if(lease?.channel===channel)return lease;
    need(!action && !lease && takeover===false,'native_owned_busy');
    return lease=Object.freeze({channel,nonce:randomUUID()});
  },
  disconnect(channel){if(lease?.channel===channel)lease=null;},
  // The public adapter never forwards arbitrary OMP commands or approvals. The worker is
  // never started/resumed by inspect, claim, a reconnect, refreshing or an incoming prompt.
  async send(t,requestId,message){
    need(holds(t)&&uuid(requestId)&&text(message)&&!action);
    const hash=createHash('sha256').update(message).digest('hex');if(spent.has(requestId)){const old=spent.get(requestId);need(old.hash===hash,'native_owned_stale');return old.value;}need(spent.size<128,'native_owned_limit');
    action=true;
    try{
      const before=await state();need(holds(t)&&!before.isStreaming&&before.isSettled===true,'native_owned_busy');
      const unknown=Object.freeze({requestId,status:'unknown'});spent.set(requestId,{hash,value:unknown});
      const d=await rpc.request('prompt',{message},8000);need(holds(t)&&d.command==='prompt'&&d.success===true);
      const receipt=Object.freeze({requestId,status:'admitted_not_completed'});spent.set(requestId,{hash,value:receipt});return receipt;
    }finally{action=false;}
  },
  async controls(t,body,verb){
   need(holds(t)&&!action);need(['models','model','goal','pauseGoal'].includes(verb));
   if(verb==='goal'||verb==='pauseGoal')fail('native_rpc_disabled'); // stock rejects goal in a --no-tools session; no permission change.
   action=true;
   try{const s=await state();need(holds(t)&&s.isSettled===true&&!s.isStreaming,'native_owned_busy');
    if(verb==='models'){
      catalogOwner=null;models.clear();const q=await rpc.request('get_available_models',{},12000);need(holds(t)&&q.command==='get_available_models'&&q.success&&Array.isArray(q.data?.models)&&q.data.models.length<=8192);
      const picks=[];for(const v of q.data.models){if(typeof v?.id!=='string'||typeof v.provider!=='string'||!(/^[A-Za-z0-9._:/@+-]{1,120}$/u.test(v.id))||!(/^[A-Za-z0-9._-]{1,32}$/u.test(v.provider)))continue;
       if([...models.values()].some(x=>x.id===v.id&&x.provider===v.provider))continue;
       if(picks.length===64)break;const ref=randomUUID();models.set(ref,{id:v.id,provider:v.provider});picks.push({ref,label:v.provider+'/'+v.id});}
      need(holds(t));catalogOwner=t;return {models:picks,truncated:q.data.models.length>picks.length};
    }
    const id=body.requestId;need(uuid(id)&&uuid(body.model)&&t===catalogOwner&&models.has(body.model),'native_owned_stale');
    if(changes.has(id)){const old=changes.get(id);need(old.model===body.model&&old.applied===true,'native_owned_stale');return {requestId:id,applied:true};}
    need(changes.size<128,'native_owned_limit');const picked=models.get(body.model);changes.set(id,{model:body.model,applied:false});
    const d=await rpc.request('set_model',{provider:picked.provider,modelId:picked.id},12000);need(holds(t)&&d.command==='set_model'&&d.success&&d.data?.id===picked.id&&d.data?.provider===picked.provider);
    const now=await state();need(holds(t)&&now.model?.id===picked.id&&now.model?.provider===picked.provider);changes.set(id,{model:body.model,applied:true});
    return {requestId:id,applied:true};
   }finally{action=false;}
  },
  async stop(t){need(holds(t)&&!action);action=true;
    try{const v=await state();need(holds(t)&&!v.isStreaming&&v.isSettled===true,'native_owned_busy');
      closed=true;lease=null;const out=await rpc.close();need(out!=='running'&&(proc.exitCode!==null||proc.signalCode!==null));return true;
    }finally{action=false;}
  },
  async dispose(){closed=true;lease=null;try{await rpc.close();}catch{}},
 });acceptedChildren.add(obj);return obj;
}
export const isPocketOwnedWorker=x=>acceptedChildren.has(x);

// Sleeping sessions are never inferred by scanning a user's OMP history. This can only
// open an exact file from a Pocket-created, explicitly stopped, cryptographically sealed record.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {sealOwnedJournal} from './pocket-owned-observer.mjs';
const exec=promisify(execFile);
export async function stockClaimsReleased(omp,sid,cwd){
 need(sessionUuid(sid)&&process.versions.bun&&fs.realpathSync(omp)===fs.realpathSync(process.execPath));
 const {BUN_BE_BUN:_unused,...env}=process.env;
 let out;
 try{({stdout:out}=await exec(omp,['session','lease','--json','--',sid],{cwd,env,shell:false,timeout:4000,maxBuffer:4096,encoding:'buffer'}));
  const d=JSON.parse(out.toString('utf8'));return d&&Object.keys(d).sort().join(',')==='held,unknown'&&Array.isArray(d.held)&&d.held.length===0&&Array.isArray(d.unknown)&&d.unknown.length===0;
 }finally{out?.fill(0);}
}
export async function wakeOwnedWorker({workspace,sessionDir,ownersDir,omp,sessionId,filename,seal,archive=false,cwdStamp,authority,standing,mark=()=>{}}){
 need(typeof authority==='function'&&authority()===true&&typeof standing==='function'&&standing()===true&&sessionUuid(sessionId));
 const program=fs.realpathSync(process.execPath);need(process.versions.bun&&fs.realpathSync(omp)===program,'native_owned_stock_only');
 mark('wake-seal');const before=sealOwnedJournal(sessionDir,filename,sessionId,workspace,archive);
 need(['dev','ino','digest','bytes'].every(k=>before[k]===seal?.[k]),'native_owned_stale');
 need(await stockClaimsReleased(program,sessionId,workspace)&&authority()===true,'native_owned_busy');
 mark('wake-released');
 let fd;
 const release=()=>{if(fd!==undefined){fs.closeSync(fd);fd=undefined;}};
 if(archive){
   fd=fs.openSync(workspace,fs.constants.O_DIRECTORY|fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{const st=fs.fstatSync(fd,{bigint:true});
    need(st.dev+':'+st.ino===cwdStamp&&st.uid===BigInt(process.getuid())&&!(st.mode&0o022n),'native_owned_stale');
   }catch(e){release();throw e;}
 }
 const rpc=new RpcSession({cwd:workspace,pinnedDirectory:archive?'/proc/'+process.pid+'/fd/'+fd:undefined,ompBin:program,sessionDir,resume:filename,extraArgs:['--no-tools','--no-pty','--approval-mode','always-ask'],autoApprove:false});
 let returned=false;
 try{need(authority()===true);
   const now=sealOwnedJournal(sessionDir,filename,sessionId,workspace,archive);need(['dev','ino','digest','bytes'].every(k=>now[k]===seal[k]),'native_owned_stale');
   await rpc.start();release();mark('wake-rpc-ready');
   need(authority()===true);const proc=rpc.child;
   const s=await rpc.getState();need(s.sessionId===sessionId&&s.sessionFile===filename&&authority()===true);
   mark('wake-exact-sid-path');const p=bindRetainedOwner({child:proc,executable:program,ownersDir,sid:sessionId,filename,cwd:workspace,archive});
   // Reject continuations and generated replacement files rather than trusting returned ID alone.
   const physical=fs.lstatSync(filename,{bigint:true});
   need(String(physical.dev)===seal.dev&&String(physical.ino)===seal.ino&&p.current()&&authority()===true);
   // Identity/file/owner are necessary but not sufficient if stock rewrote/elided old text.
   // Stock can append fresh non-content activation, but cannot truncate/move any of the sealed prefix.
   mark('wake-locked-exact-inode');need(sealedPrefixStillMatches(filename,seal),'native_owned_stale');mark('wake-sealed-prefix');
   const rr=await rpc.request('get_tree',{},8000);need(rr.command==='get_tree'&&rr.success===true&&p.current()&&authority());
   const fresh=ownedProjection(rr.data,sessionId);need(fresh.rendered===seal.rendered&&isOwnedResumeTail(rr.data,seal.leaf),'native_owned_stale');mark('wake-sealed-authored-branch');
   const h=makeHandle({rpc,proc,proof:p,planned:sessionId,filename,authority:standing});await h.inspect();
   returned=true;return h;
 }catch{fail('native_owned_not_ready');}finally{release();if(!returned){try{await rpc.close();}catch{}}}
}
import {createHash} from 'node:crypto';
export function sealedPrefixStillMatches(file,s){
 if(!Number.isSafeInteger(s?.bytes)||s.bytes<=0||s.bytes>33554432||!(/^[a-f0-9]{64}$/u.test(s.digest)))return false;
 const flags=fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK;let fd,b;
 try{fd=fs.openSync(file,flags);const st=fs.fstatSync(fd,{bigint:true});
 if(!st.isFile()||st.nlink!==1n||st.uid!==BigInt(process.getuid())||st.mode&0o022n||String(st.dev)!==s.dev||String(st.ino)!==s.ino||st.size<BigInt(s.bytes))return false;
 const hash=createHash('sha256');b=Buffer.alloc(65536);
 for(let offset=0;offset<s.bytes;){const count=fs.readSync(fd,b,0,Math.min(b.length,s.bytes-offset),offset);if(!count)return false;hash.update(b.subarray(0,count));offset+=count;}
 const last=fs.fstatSync(fd,{bigint:true}),current=fs.lstatSync(file,{bigint:true});return last.ctimeNs===st.ctimeNs&&current.ino===st.ino&&current.dev===st.dev&&current.ctimeNs===st.ctimeNs&&hash.digest('hex')===s.digest;
 }catch{return false;}finally{b?.fill(0);if(fd!=null)fs.closeSync(fd);}
}

// Native tree only. Reuse Pocket's tested current-branch /clear-aware visible-text projection.
// Never send tool output, system/thinking sections, id/path, collateral branches or the raw OMP tree.
export function ownedProjection(t,sid){
 need(sessionUuid(sid)&&t&&Array.isArray(t.tree)&&t.tree.length<=16384&&Object.hasOwn(t,'leafId'));
 const pending=[...t.tree],map=new Map();
 while(pending.length){need(map.size<16384);const n=pending.pop(),e=n?.entry;need(e&&typeof e.id==='string'&&e.id.length<=128&&!map.has(e.id)&&Array.isArray(n.children)&&n.children.length+pending.length<=16384);
 map.set(e.id,e);pending.push(...n.children);}
 const p=projectActiveContext({getSessionId:()=>sid,getLeafId:()=>t.leafId,getEntry:k=>map.get(k)},sid,true);
 const messages=p.rows.map(r=>({role:r.role,text:r.text}));const dto={messages,truncated:p.truncated===true};
 return {stamp:createHash('sha256').update(JSON.stringify([t.leafId,dto])).digest('hex'),rendered:createHash('sha256').update(JSON.stringify([p.rows,p.truncated])).digest('hex'),leaf:t.leafId,dto};
}

export function isOwnedResumeTail(t,oldLeaf){
 if(!(oldLeaf===null||typeof oldLeaf==='string'&&/^[a-zA-Z0-9_-]{1,128}$/u.test(oldLeaf)))return false;
 if(t.leafId===oldLeaf)return true;
 let q=[...t.tree],m=new Map(),limit=16384;
 while(q.length){if(--limit<0)return false;let n=q.pop();if(!n?.entry||!Array.isArray(n.children)||m.has(n.entry.id)||n.children.length+q.length>16384)return false;
 m.set(n.entry.id,n.entry);q.push(...n.children);}
 let leaf=t.leafId;
 for(let n=0;n<12&&leaf!==null;++n){const e=m.get(leaf);if(!e||typeof e.id!=='string')return false;
 const ks=Object.keys(e),base=['id','type','parentId','timestamp','runtime'];let allowed=[];
 if(e.type==='custom'&&e.customType==='session_activation'){allowed=['customType'];}
 else if(e.type==='custom'&&e.customType==='session_exit'){allowed=['customType','data'];const d=e.data;if(!d||!['normal','signal','process_exit'].includes(d.kind)||typeof d.reason!=='string'||!(['dispose','process_exit','SIGINT','SIGTERM','shutdown'].includes(d.reason)||(d.kind==='signal'&&['sigint','sigterm'].includes(d.reason)))||typeof d.recordedAt!=='string'||Object.keys(d).some(k=>!['kind','reason','recordedAt'].includes(k)))return false;}
 else if(e.type==='thinking_level_change'&&[null,'off','minimal','low','medium','high','xhigh','max','ultra','auto'].includes(e.thinkingLevel)&&[null,'off','minimal','low','medium','high','xhigh','max','ultra','auto'].includes(e.configured)){allowed=['thinkingLevel','configured'];}
 else if(e.type==='service_tier_change'&&e.serviceTier===null){allowed=['serviceTier'];}else return false;
 if(ks.some(k=>!base.includes(k)&&!allowed.includes(k)))return false;
 leaf=e.parentId;if(leaf===oldLeaf)return true;
 }return false;
}
