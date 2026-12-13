// SPDX-License-Identifier: Apache-2.0
// INTERNAL, LOCAL, PASSIVE. Never calls new_session, sends input, opens a relay, or launches anything.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import { ChildProcess } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
const {O_RDONLY,O_NONBLOCK,O_NOFOLLOW,O_DIRECTORY}=fs.constants;
const MAYBE_FILE=O_RDONLY|O_NONBLOCK|O_NOFOLLOW;
const DIR=MAYBE_FILE|O_DIRECTORY;
const fail=c=>{const e=new Error(c);e.code=c;throw e;};
const need=(x,c='unverified')=>{if(!x)fail(c);};
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.mode===b.mode;
const stat=p=>fs.lstatSync(p,{bigint:true});
const fstat=fd=>fs.fstatSync(fd,{bigint:true});
const U=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const uuid=x=>typeof x==='string'&&x.length===36&&U.test(x);
const own=x=>x&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,k)=>own(x)&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const id=x=>typeof x==='string'&&/^[0-9a-f]{8}$/u.test(x);
const iso=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(x)&&new Date(x).toISOString()===x;
const V=new Set(['off','minimal','low','medium','high','xhigh','max','ultra','auto']);
function safeDir(p,priv) {
  need(typeof p==='string'&&path.isAbsolute(p)&&fs.realpathSync(p)===p,'unsafe-dir');
  const me=BigInt(process.getuid());
  for(let q=p;;q=path.dirname(q)){
    const s=stat(q);const temp=q!==p&&s.uid===0n&&(s.mode&0o1000n)!==0n;
    need(s.isDirectory()&&(s.uid===me||s.uid===0n)&&(!(s.mode&0o022n)||temp),'unsafe-dir');
    if(q===p&&priv)need(s.uid===me&&!(s.mode&0o077n),'not-private');
    if(q==='/')break;
  }
  return stat(p);
}
function boundedFiles(p) {
  const d=fs.opendirSync(p),out=[];
  try{let e;while((e=d.readSync())!==null){need(out.length<16,'too-many-files');out.push(e.name);}}finally{d.closeSync();}
  return out;
}
// The stock JSONL writer can leave its own empty OS-lock sidecar. This file
// never substitutes for the separate, live session-owner OFD proof.
export function checkJournalDirectory(dir,name) {
  const names=boundedFiles(dir);
  need(names.includes(name),'unexpected-dir-contents');
  if(names.length===1)return;
  const lock='.'+name+'.lock.os';
  need(names.length===2&&names.includes(lock),'unexpected-dir-contents');
  const s=stat(path.join(dir,lock));
  need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&
    s.size===0n&&!(s.mode&0o022n),'unsafe-journal-sidecar');
}
function entry(row,at) {
  const k=['type','id','parentId','timestamp','runtime'];
  need(own(row)&&row.parentId===at&&id(row.id)&&iso(row.timestamp),'not-blank-metadata');
  need(exact(row.runtime,['version'])&&typeof row.runtime.version==='string'&&row.runtime.version.length<=40,'unknown-runtime-mark');
  if(row.type==='custom') {
    need(exact(row,[...k,'customType'])&&row.customType==='session_activation','not-root-activation');
  } else if(row.type==='model_change') {
    // Stock OMP can seed an empty session with its selected provider/model.
    // This is metadata only. Reject fallbacks, additional fields and free text.
    need(at===null && exact(row,[...k,'model','resolvedModelIsFallback']) &&
      row.resolvedModelIsFallback===false && typeof row.model==='string' &&
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(row.model),
      'not-blank-model');
  } else if(row.type==='thinking_level_change') {
    need(exact(row,[...k,'thinkingLevel','configured'])&&[row.thinkingLevel,row.configured].every(v=>v===null||V.has(v)),'not-blank-thinking');
  } else if(row.type==='service_tier_change') {
    // Default fixture has no service-tier override. Accept only null, never arbitrary embedded objects.
    need(exact(row,[...k,'serviceTier'])&&row.serviceTier===null,'not-default-tier');
  } else fail('unknown-entry');
  return row.id;
}
export function validateBlankTree(tree, initialRpc=false) {
  need(exact(tree,['tree','leafId'])&&Array.isArray(tree.tree),'invalid-tree');
  let nodes=tree.tree,at=null;const out=[],seen=new Set();let prior=-1;
  const sequence=initialRpc && nodes[0]?.entry?.type==='model_change'
    ? ['model_change','thinking_level_change','custom']
    : ['custom','thinking_level_change','service_tier_change'];
  while(nodes.length){
    need(nodes.length===1&&out.length<8,'branched-or-busy');
    const n=nodes[0];need(exact(n,['entry','children'])&&Array.isArray(n.children),'unverified-node');
    at=entry(n.entry,at);
    // A fresh RPC process selects its model before activation. Explicit new_session
    // instead activates first. Neither form may contain turns or repeat metadata.
    const order=sequence.indexOf(n.entry.type);
    need(order>prior,'not-startup-sequence');
    prior=order;need(!seen.has(at),'duplicate-entry');seen.add(at);out.push(n.entry);nodes=n.children;
  }
  need(tree.leafId===at,'leaf-mismatch');return out;
}
function jsonl(bytes,cwd,sid,where,expectedRows) {
  let s;try{s=new TextDecoder('utf8',{fatal:true}).decode(bytes);}catch{fail('invalid-utf8');}
  const lines=s.split('\n');need(lines.pop()===''&&lines.length>=2&&lines.length<=10,'invalid-journal');
  need(Buffer.byteLength(lines[0],'utf8')===255,'invalid-title-slot');
  let parsed;try{parsed=lines.map(x=>JSON.parse(x));}catch{fail('invalid-jsonl');}
  const [t,h,...rows]=parsed;
  need(parsed.every((v,i)=>JSON.stringify(v)===lines[i]),'noncanonical-or-duplicate-key');
  need(exact(t,['type','v','title','updatedAt','pad'])&&t.type==='title'&&t.v===1&&t.title===''&&iso(t.updatedAt)&&typeof t.pad==='string'&&/^ *$/u.test(t.pad),'non-blank-title');
  need(exact(h,['type','version','id','timestamp','cwd'])&&h.type==='session'&&h.version===3&&h.cwd===cwd&&h.id===sid&&iso(h.timestamp),'unrelated-header');
  need(where===h.timestamp.replace(/[:.]/gu,'-')+'_'+sid+'.jsonl','journal-name');
  let at=null;const seen=new Set();
  for(const x of rows){at=entry(x,at);need(!seen.has(at),'duplicate-entry');seen.add(at);}
  need(isDeepStrictEqual(rows,expectedRows),'disk-tree-mismatch');return {sid,at};
}
function stamp(s){return [s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join(':');}
function pinnedFile(p,cwd,sid,rows){
 const prior=stat(p),uid=BigInt(process.getuid());
 need(prior.isFile()&&prior.nlink===1n&&prior.uid===uid&&!(prior.mode&0o022n)&&prior.size>0n&&prior.size<=16384n,'unsafe-or-oversize');
 const fd=fs.openSync(p,MAYBE_FILE);
 try{
  const st=fstat(fd);need(stamp(prior)===stamp(st),'journal-replaced');
  const bytes=Buffer.alloc(Number(st.size)+1);let n=0;
  do{const k=fs.readSync(fd,bytes,n,bytes.length-n,null);if(!k)break;n+=k;}while(n<bytes.length);
  try{need(n===Number(st.size),'journal-changed');const r=jsonl(bytes.subarray(0,n),cwd,sid,path.basename(p),rows);
      need(stamp(fstat(fd))===stamp(st)&&stamp(stat(p))===stamp(st),'journal-changed');
      return {stamp:stamp(st),r};}finally{bytes.fill(0);}
 }finally{fs.closeSync(fd);}
}
function procIdentity(child,exe,binPin) {
 need(child instanceof ChildProcess&&Number.isSafeInteger(child.pid)&&child.pid>1&&child.exitCode===null&&child.signalCode===null&&!child.killed,'child-not-live');
 const pid=child.pid,p='/proc/'+pid,st=stat(p);
 need(st.uid===BigInt(process.getuid()),'foreign-process');
 const actual=fs.statSync(p+'/exe',{bigint:true});
 need(same(stat(exe),binPin)&&same(actual,binPin),'unexpected-executable');
 const statline=fs.readFileSync(p+'/stat','utf8'),end=statline.lastIndexOf(') ');
 need(end>=0,'stat-shape');const rest=statline.slice(end+2).split(' ');need(rest[0]!=='Z'&&/^\d+$/u.test(rest[19]),'process-ended');
 return [pid,rest[19],actual.dev,actual.ino].join(':');
}
function ofdObservation(child,owners,sid){
 // Positive only if the *actual kernel descriptor of this retained child* holds the exact sidecar inode.
 const p=path.join(owners,sid+'.lock'),uid=BigInt(process.getuid());
 const og=safeDir(owners,true);const s=stat(p);need(s.uid===uid&&s.nlink===1n&&s.size===0n&&s.isFile()&&!(s.mode&0o022n),'unsafe-owner-file');
 const major=((s.dev>>8n)&0xfffn)|((s.dev>>32n)&~0xfffn),minor=(s.dev&255n)|((s.dev>>12n)&~255n);
 const prefix='/proc/'+child.pid+'/',d=fs.opendirSync(prefix+'fd');let count=0;
 try{for(let f;(f=d.readSync())!==null;){
   need(++count<=256,'fd-limit');if(!/^\d+$/u.test(f.name))continue;
   const ref=prefix+'fd/'+f.name;
   try{const f1=fs.statSync(ref,{bigint:true});if(!same(f1,s))continue;
     const fd=fs.openSync(prefix+'fdinfo/'+f.name,MAYBE_FILE);
     let x;
     try{const b=Buffer.alloc(8193),n=fs.readSync(fd,b,0,b.length,0);need(n<b.length,'fdinfo-limit');x=b.subarray(0,n).toString('ascii');}finally{fs.closeSync(fd);}
     for(const l of x.split('\n')){
       const m=/^lock:\s+\d+:\s+OFDLCK\s+ADVISORY\s+WRITE\s+-1\s+([0-9a-fA-F]+):([0-9a-fA-F]+):(\d+)\s+0\s+EOF$/u.exec(l);
       if(!m||BigInt('0x'+m[1])!==major||BigInt('0x'+m[2])!==minor||BigInt(m[3])!==s.ino)continue;
       need(same(s,fs.statSync(ref,{bigint:true}))&&same(s,stat(p))&&same(og,safeDir(owners,true)),'owner-changed');
       return [s.dev,s.ino].join(':');
     }
   }catch(e){if(e.code!=='ENOENT')throw e;}
 }}finally{d.closeSync();}
 return null;
}
// Call from just the approved launcher BEFORE spawning; a nonempty directory cannot bind.
export function pinFreshWorkspace({sessionDir,cwd}) {
 need(process.platform==='linux','linux-only');
 const homePin=safeDir(sessionDir,true),cwdPin=safeDir(cwd,false);
 need(sessionDir!==cwd&&boundedFiles(sessionDir).length===0,'require-exclusive-empty-root');
 const dirfd=fs.openSync(sessionDir,DIR);let closed=false,bound=false;
 const roots=()=>{need(!closed&&same(fstat(dirfd),homePin)&&same(safeDir(sessionDir,true),homePin)&&same(safeDir(cwd,false),cwdPin),'root-replaced');};
 function bind({child,executable,ownersDir,readRpc}){
   roots();need(!bound&&typeof readRpc==='function','already-bound');bound=true;
   need(fs.realpathSync(executable)===executable,'bad-binary');const ex=stat(executable);
   need(ex.isFile()&&(ex.uid===0n||ex.uid===BigInt(process.getuid()))&&!(ex.mode&0o022n),'bad-binary');
   need(child?.stdin?.writable===true&&child?.stdout?.readable===true&&child.spawnfile===executable,'not-held-stdio-child');
   const ownersPin=safeDir(ownersDir,true);
   const who=procIdentity(child,executable,ex);let request=null,initial=null,observed=null,wasLocked=false,lockedInode=null;
   const guard=()=>{roots();need(same(ownersPin,safeDir(ownersDir,true)),'owner-dir-changed');need(who===procIdentity(child,executable,ex),'child-changed');};
   const states=s=>{need(own(s)&&uuid(s.sessionId)&&typeof s.sessionFile==='string'&&path.dirname(s.sessionFile)===sessionDir&&
     s.sessionFile===path.join(sessionDir,path.basename(s.sessionFile))&&
     /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_[a-f0-9-]{36}\.jsonl$/u.test(path.basename(s.sessionFile))&&
     path.basename(s.sessionFile).endsWith('_'+s.sessionId+'.jsonl'),'unexpected-location');
     need(s.messageCount===0&&s.isStreaming===false&&s.isCompacting===false&&s.queuedMessageCount===0&&
     s.hasPendingAsyncWork===false&&s.isSettled===true&&s.goal===null,'not-blank-idle');
     return {sid:s.sessionId,file:s.sessionFile};};
   const eq=(x,y)=>x.sid===y.sid&&x.file===y.file;
   const call=async (method)=>{guard();let v;try{v=await readRpc(child,method);}catch{fail('stock-rpc-unavailable');}guard();return v;}; // read capability, no command/arguments from callers.
   const view=async(expected)=>{
     const first=states(await call('get_state'));if(expected)need(expected===first.sid,'wrong-session');
     const m=await call('get_messages');need(exact(m,['messages'])&&Array.isArray(m.messages)&&m.messages.length===0,'has-messages');
     const rows=validateBlankTree(await call('get_tree'), !initial);need(eq(first,states(await call('get_state'))),'session-changed');
     return {...first,rows};
   };
   return Object.freeze({
     // Called before any transition by the tested adapter. This inspection never causes one.
     async recognizeInitialBlank(expectedFreshId){
      guard();need(!initial&&!request&&uuid(expectedFreshId),'already-recognized-or-no-id');
      request=expectedFreshId;need(boundedFiles(sessionDir).length===0,'root-no-longer-empty');
      const a=await view();need(a.sid!==request,'not-a-new-id');
      const b=await view(a.sid);need(eq(a,b)&&isDeepStrictEqual(a.rows,b.rows),'state-or-tree-changed');
      // No durable journal at start; actual original child, private folder minted for it, no reused content.
      need(boundedFiles(sessionDir).length===0,'root-no-longer-empty');initial=a;return true;
     },
     // Caller preselects a fresh opaque ID (RPC new_session supports explicit id); don't infer it from a later scan.
     async observeAfterExplicitNew(expected,changeResult){
      guard();need(initial&&uuid(expected)&&expected===request&&expected!==initial.sid,'no-confirmed-new-id');
      need(exact(changeResult,['cancelled'])&&changeResult.cancelled===false,'cancelled-or-no-ack');
      if(observed)need(observed.sid===expected,'expected-id-changed');
      const a=await view(expected);
      const just=()=>checkJournalDirectory(sessionDir,path.basename(a.file));
      just();const j=pinnedFile(a.file,cwd,expected,a.rows);
      if(observed)need(j.stamp===observed.stamp,'replaced-or-edited-after-receipt');
      const oscan=()=>{try{return ofdObservation(child,ownersDir,expected);}catch{return null;}};
      const l1=oscan();
      const b=await view(expected);need(eq(a,b)&&isDeepStrictEqual(a.rows,b.rows),'state-or-tree-changed');just();
      const chk=pinnedFile(b.file,cwd,expected,b.rows);need(chk.stamp===j.stamp,'journal-changed');const l2=oscan();guard();
      const currentLocked=l1!==null&&l1===l2;
      if(wasLocked)need(currentLocked&&lockedInode===l2,'owner-not-current');
      if(currentLocked){wasLocked=true;lockedInode=l2;}
      observed={sid:expected,stamp:j.stamp};
      return Object.freeze({kind:'local-blank-observation',persistedBlank:true,
        liveChildHeldExactOfd:currentLocked,readyToWrite:false});
     },
   });
 }
 return Object.freeze({bind,close(){if(!closed){closed=true;fs.closeSync(dirfd);}}});
}

// Product-local primitive: matches an original, retained process (not a PID found by scanning).
// An owner is witnessed afresh before each command. The constructor never acquires the lock.
// Archive projects can live under shared, root-owned mount points. Never
// relax checks for the journal, owner files, or a phone-chosen new workspace.
export function archiveStamp(cwd){
 need(typeof cwd==='string'&&path.isAbsolute(cwd)&&cwd!=='/'&&cwd.length<=2048&&
  path.resolve(cwd)===cwd&&fs.realpathSync(cwd)===cwd,'unsafe-dir');
 const s=stat(cwd);
 need(s.isDirectory()&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n),'unsafe-dir');
 for(let p=path.dirname(cwd);p!=='/';p=path.dirname(p)){
  const a=stat(p);need(a.isDirectory()&&(a.uid===0n||a.uid===s.uid&&!(a.mode&0o022n)),'unsafe-dir');
 }
 return s.dev+':'+s.ino;
}
function retainedDir(cwd,archive){
 if(!archive)return safeDir(cwd,false);
 archiveStamp(cwd);return stat(cwd);
}
function journalDir(dir,archive){
 const s=safeDir(dir,!archive);
 need(s.uid===BigInt(process.getuid()),'unsafe-dir');return s;
}
export function bindRetainedOwner({child, executable, ownersDir, sid, filename, cwd,archive=false}) {
 need(uuid(sid)&&path.basename(filename).endsWith('_'+sid+'.jsonl'),'wrong-identity');
 const cwdPin=retainedDir(cwd,archive), dirPin=journalDir(path.dirname(filename),archive),
   ownersPin=safeDir(ownersDir,true), bin=stat(executable), birth=procIdentity(child,executable,bin);
 need(child.spawnfile===executable&&child.stdin?.writable===true,'not-retained-stdio');
 const journal=stat(filename);need(journal.isFile()&&journal.uid===BigInt(process.getuid())&&journal.nlink===1n&&!(journal.mode&0o022n),'unsafe-journal');
 const lock=ofdObservation(child,ownersDir,sid);need(lock!=null,'no-exact-stock-lock');
 const current=()=>{try{return same(cwdPin,retainedDir(cwd,archive))&&
    (!archive||same(cwdPin,fs.statSync('/proc/'+child.pid+'/cwd',{bigint:true})))&&same(dirPin,journalDir(path.dirname(filename),archive))&&same(ownersPin,safeDir(ownersDir,true))&&
    procIdentity(child,executable,bin)===birth&&same(stat(filename),journal)&&stat(filename).nlink===1n&&
    ofdObservation(child,ownersDir,sid)===lock;}catch{return false;}};
 need(current(),'lost-proof');return Object.freeze({current});
}

// Local proof for already Pocket-owned sealed journals only. Compares the physical inode,
// owner, bound SID header and current fs metadata before and after hashing. No archive enumeration.
export function sealOwnedJournal(dir,file,sid,cwd,archive=false){
 need(uuid(sid)&&path.isAbsolute(dir)&&path.dirname(file)===dir&&path.basename(file).endsWith('_'+sid+'.jsonl'),'wrong-journal');
 journalDir(dir,archive);retainedDir(cwd,archive);const st=stat(file);need(st.isFile()&&st.uid===BigInt(process.getuid())&&st.nlink===1n&&(st.mode&0o022n)===0n&&st.size>0n&&st.size<=33554432n,'unsafe-journal');
 const fd=fs.openSync(file,MAYBE_FILE);try{need(stamp(st)===stamp(fstat(fd)),'changed');
 const hash=createHash('sha256'),b=Buffer.alloc(65536),head=Buffer.alloc(8192);let pos=0,hlen=0;
 try{while(pos<Number(st.size)){const n=fs.readSync(fd,b,0,Math.min(b.length,Number(st.size)-pos),pos);need(n>0,'short-journal');if(hlen<head.length){const l=Math.min(n,head.length-hlen);b.copy(head,hlen,0,l);hlen+=l;}hash.update(b.subarray(0,n));pos+=n;}
 const nl=head.indexOf(10,256);need(head[255]===10&&nl>256&&nl<hlen,'bad-header');const x=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(head.subarray(256,nl)));
 need(JSON.stringify(x)===new TextDecoder('utf8',{fatal:true}).decode(head.subarray(256,nl))&&(exact(x,['type','version','id','timestamp','cwd'])||archive&&exact(x,['type','version','id','timestamp','cwd','title','titleSource'])&&typeof x.title==='string'&&typeof x.titleSource==='string')&&x.type==='session'&&x.version===3&&x.id===sid&&x.cwd===cwd&&iso(x.timestamp),'wrong-header');
 need(stamp(stat(file))===stamp(st)&&stamp(fstat(fd))===stamp(st),'changed');return {dev:String(st.dev),ino:String(st.ino),digest:hash.digest('hex'),bytes:pos};}
 finally{b.fill(0);head.fill(0);}}finally{fs.closeSync(fd);}
}
