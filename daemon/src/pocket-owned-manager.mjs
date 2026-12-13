// SPDX-License-Identifier: Apache-2.0
// Local, explicit grant + bounded durable journal for Pocket-owned stock workers.
// None of the phone-visible DTOs contains a path, user account, key, PID or native CLI.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {randomUUID,createHash} from 'node:crypto';
import {ownedProjection,createPocketWorker,wakeOwnedWorker,isPocketOwnedWorker,stockClaimsReleased} from './pocket-owned-worker.mjs';
import {sealOwnedJournal,archiveStamp} from './pocket-owned-observer.mjs';
const fail=(code='native_rpc_denied')=>{throw Object.assign(new Error(code),{code});};
const need=(x,c)=>{if(!x)fail(c);};
const id=x=>typeof x==='string'&&x.length===36&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(x);
const v4=x=>id(x)&&x[14]==='4';
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const same=(a,b)=>a&&b&&['epoch','standing','device'].every(k=>a[k]===b[k]);
const validLabel=s=>typeof s==='string'&&s.length<=40&&s!==''&&s.trim()===s&&/^[\p{L}\p{N} _‐-]+$/u.test(s);
const pri=p=>{const s=fs.lstatSync(p,{bigint:true});need(s.isDirectory()&&s.uid===BigInt(process.getuid())&&(s.mode&0o7777n)===0o700n);return s;};
function workStamp(p){need(typeof p==='string'&&p!=='/'&&p.length<=2048&&p===path.resolve(p)&&fs.realpathSync(p)===p);let out;
 for(let d=p;;d=path.dirname(d)){const a=fs.lstatSync(d,{bigint:true});need(a.isDirectory()&&(a.uid===BigInt(process.getuid())||a.uid===0n)&&(!(a.mode&0o022n)||(d!==p&&a.uid===0n&&(a.mode&0o1000n))));
 if(d===p){need(a.uid===BigInt(process.getuid()));out=String(a.dev)+':'+a.ino;}if(d==='/')return out;}}
function readAt(p,missing=false){
 let f;try{f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(missing&&e.code==='ENOENT')return null;throw e;}
 try{const a=fs.fstatSync(f,{bigint:true});need(a.isFile()&&a.uid===BigInt(process.getuid())&&a.nlink===1n&&(a.mode&0o7777n)===0o600n&&a.size>0n&&a.size<32768n);
 const buf=Buffer.alloc(Number(a.size)+1);try{need(fs.readSync(f,buf,0,buf.length,0)===Number(a.size));const v=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(buf.subarray(0,-1)));const b=fs.lstatSync(p,{bigint:true});need(a.ino===b.ino&&a.dev===b.dev&&a.ctimeNs===b.ctimeNs);return v;}finally{buf.fill(0);}}
 finally{fs.closeSync(f);}}
function putAt(p,v){const dir=path.dirname(p),tmp=path.join(dir,'.part-'+randomUUID()),b=Buffer.from(JSON.stringify(v));need(b.length<32768);
 try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,b);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,p);const d=fs.openSync(dir,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
 finally{b.fill(0);try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}}
const names=new Set(['reserved','live','sleeping','opening','uncertain']);
const archiveRoot=()=>path.join(os.homedir(),'.omp','agent','sessions');
const validBucket=s=>typeof s==='string'&&s.length>0&&s.length<=240&&!s.startsWith('.')&&path.basename(s)===s&&!s.includes('\0');
const goodRow=r=>exact(r,['sid','request','generation','phase','file','seal','wake',...(Object.hasOwn(r,'archive')?['archive']:[]),...(Object.hasOwn(r,'originCwd')?['originCwd','originStamp']:[])])&&
 (!Object.hasOwn(r,'originCwd')||r.archive&&typeof r.originCwd==='string'&&r.originCwd===path.resolve(r.originCwd)&&typeof r.originStamp==='string'&&/^\d+:\d+$/.test(r.originStamp))&&
 (Object.hasOwn(r,'archive')?validBucket(r.archive)&&id(r.sid)&&['4','7'].includes(r.sid[14])&&r.file!==null:v4(r.sid))&&v4(r.request)&&v4(r.generation)&&names.has(r.phase)&&
 (r.file===null||typeof r.file==='string'&&r.file.length<=128&&/^[0-9TZ:-]+_[a-f0-9-]{36}\.jsonl$/u.test(r.file)&&r.file.endsWith('_'+r.sid+'.jsonl'))&&
 (r.wake===null||exact(r.wake,['id','generation'])&&v4(r.wake.id)&&v4(r.wake.generation))&&(r.seal===null||exact(r.seal,['dev','ino','digest','bytes','leaf','rendered'])&&(r.seal.leaf===null||typeof r.seal.leaf==='string'&&/^[a-zA-Z0-9_-]{1,128}$/u.test(r.seal.leaf))&&typeof r.seal.rendered==='string'&&/^[0-9a-f]{64}$/u.test(r.seal.rendered)&&[r.seal.dev,r.seal.ino].every(x=>typeof x==='string'&&/^\d{1,30}$/u.test(x))&&typeof r.seal.digest==='string'&&/^[a-f0-9]{64}$/u.test(r.seal.digest)&&Number.isSafeInteger(r.seal.bytes)&&r.seal.bytes>0&&r.seal.bytes<=33554432);
export function pocketOwnedManager({root,owner,omp,current,liveWitness,mark=()=>{}}){
 const file=path.join(root,'owned-workspace-v1.json'),lock=file+'.lock',stash=path.join(root,'owned-runs-v1'),live=new Map();
 const local=()=>{need(v4(owner)&&current()===true);pri(root);};
 const load=(metadataOnly=false)=>{local();const x=readAt(file,true);if(!x)return null;
 need(exact(x,['v','owner','epoch','standing','device','workspace','cwd','stamp','label','rows'])&&x.v===1&&x.owner===owner&&[x.epoch,x.standing,x.workspace].every(v4)&&id(x.device)&&validLabel(x.label)&&typeof x.cwd==='string'&&x.cwd===path.resolve(x.cwd)&&typeof x.stamp==='string'&&/^\d{1,30}:\d{1,30}$/u.test(x.stamp)&&(metadataOnly||workStamp(x.cwd)===x.stamp)&&Array.isArray(x.rows)&&x.rows.length<=16&&x.rows.every(goodRow)&&new Set(x.rows.map(r=>r.request)).size===x.rows.length&&new Set(x.rows.map(r=>r.sid)).size===x.rows.length);return x;};
 const lockDo=f=>{local();let d;try{d=fs.openSync(lock,'wx',0o600);}catch(e){if(e.code==='EEXIST')fail('native_rpc_busy');throw e;}
 try{return f();}finally{fs.closeSync(d);fs.unlinkSync(lock);}};
 const offered=w=>{try{const x=load();return !!x&&same(x,w)&&same(x,liveWitness());}catch{return false;}};
 const selected=(w,of)=>{const x=load();need(x&&x.workspace===of&&same(x,w)&&same(x,liveWitness()));return x;};
 const dto=(x,r)=>({version:1,workspace:x.workspace,session:r.sid,generation:r.generation,phase:r.phase==='live'&&live.get(r.sid)?.handle.current()!==true?'uncertain':r.phase});
 const chosen=(x,s,g)=>{const r=x.rows.find(r=>r.sid===s);need(r&&r.generation===g,'native_owned_stale');return r;};
 function patch(w,of,s,g,fn){return lockDo(()=>{const x=selected(w,of),r=chosen(x,s,g);fn(r,x);need(x.rows.every(goodRow));putAt(file,x);return dto(x,r);});}
 function ready(w,body){const x=selected(w,body.workspace),r=chosen(x,body.session,body.generation),held=live.get(r.sid);need(r.phase==='live'&&held&&held.gen===r.generation&&isPocketOwnedWorker(held.handle),'native_owned_not_ready');return {x,r,held};}
 const archiveScope=w=>{try{
  const x=load(),a=readAt(file+'.archives',true);
  if(!offered(w)||!a||a.workspace!==x.workspace||!same(a,x))return null;
  return a.scope==='all'?'all':'workspace';
 }catch{return null;}};
 const canResume=w=>archiveScope(w)!==null;
 function args(w,x,r,allow){const permission=()=>{try{return offered(w)&&(!r.archive||canResume(w))&&
   (!r.originCwd||archiveScope(w)==='all'&&archiveStamp(r.originCwd)===r.originStamp);
  }catch{return false;}};
  return {mark,cwdStamp:r.originStamp??x.stamp,workspace:r.originCwd??x.cwd,archive:!!r.archive,sessionDir:r.archive?path.join(archiveRoot(),r.archive):path.join(stash,r.sid),ownersDir:path.join(os.homedir(),'.omp','run','session-owners'),omp,authority:()=>allow()&&permission(),standing:()=>permission()&&load()?.workspace===x.workspace};}
 async function launch(w,x,r,allow,wake){
  const opt=args(w,x,r,allow);let child;
  try{
   need(opt.authority());if(wake){if(!r.archive){pri(stash);pri(opt.sessionDir);}child=await wakeOwnedWorker({...opt,sessionId:r.sid,filename:path.join(opt.sessionDir,r.file),seal:r.seal});}
   else{try{fs.mkdirSync(stash,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}pri(stash);fs.mkdirSync(opt.sessionDir,{mode:0o700});child=await createPocketWorker({...opt,planned:r.sid});}
   need(isPocketOwnedWorker(child)&&opt.authority());const obs=await child.inspect();need(obs.sessionId===r.sid&&opt.authority());
   const g=randomUUID();
   const next=patch(w,x.workspace,r.sid,r.generation,o=>{need(o.phase===(wake?'opening':'reserved')&&opt.authority());o.file=path.basename(child.file);o.generation=g;o.phase='live';o.seal=null;});
   live.set(r.sid,{gen:g,handle:child,workspace:x.workspace,owner:x.owner,epoch:x.epoch,standing:x.standing,device:x.device});return {...next,phase:'live'};
  }catch{try{await child?.dispose();}catch{}try{patch(w,x.workspace,r.sid,r.generation,o=>{o.phase='uncertain';});}catch{}fail('native_owned_not_ready');}}
 return Object.freeze({
  canResume,archiveScope,
  archiveCwd(w){
   const scope=archiveScope(w);need(scope);const cwd=load().cwd;
   return candidate=>{try{return (candidate===cwd||scope==='all')&&archiveStamp(candidate);}catch{return false;}};
  },
  enableArchiveResume(w,workspace,enabled,scope='workspace'){return lockDo(()=>{
   const x=selected(w,workspace);need(enabled===true&&['all','workspace'].includes(scope));
   putAt(file+'.archives',{scope,workspace,epoch:x.epoch,standing:x.standing,device:x.device});return true;
  });},
  async resumeArchive(w,{workspace,requestId,confirm},allow,source){
   need(confirm===true&&v4(requestId)&&canResume(w)&&allow()&&source.fresh());
   const {file:filename,id:sid,data}=source,dir=path.dirname(filename),archive=path.basename(dir);
   need(validBucket(archive)&&dir===path.join(archiveRoot(),archive)&&id(sid)&&['4','7'].includes(sid[14]));
   const x=selected(w,workspace);
   const end=data.indexOf(10,256);need(end>256&&end<8192);
   const cwd=JSON.parse(data.subarray(256,end).toString('utf8')).cwd;
   need(cwd===x.cwd||archiveScope(w)==='all');
   need(source.cwdStamp===archiveStamp(cwd),'native_history_stale');
   const origin=cwd===x.cwd?{}:{originCwd:cwd,originStamp:archiveStamp(cwd)};
   const seal=sealOwnedJournal(dir,filename,sid,cwd,true);
   need(seal.digest===createHash('sha256').update(data).digest('hex')&&source.fresh(),'native_history_stale');
   const lines=data.toString('utf8').split('\n');if(lines.at(-1)==='')lines.pop();
   need(lines.length>=2&&lines.length<=16386,'native_history_limit');
   const tree=lines.slice(2).map(line=>({entry:JSON.parse(line),children:[]}));
   const last=tree.at(-1)?.entry,leafId=last&&Object.hasOwn(last,'activeLeafId')?last.activeLeafId:last?.id??null;
   const {leaf,rendered}=ownedProjection({tree,leafId},sid);
   need(await stockClaimsReleased(omp,sid,cwd),'native_owned_busy');
   const r=lockDo(()=>{
    const current=selected(w,workspace);
    need(canResume(w)&&allow()&&source.fresh()&&current.rows.length<16&&!live.has(sid));
    const old=current.rows.find(t=>t.sid===sid);
    need(!current.rows.some(t=>t.request===requestId)&&(!old||old.archive===archive&&old.file===path.basename(filename)&&['sleeping','uncertain','live','opening'].includes(old.phase)),'native_owned_busy');
    const row={sid,request:requestId,generation:randomUUID(),phase:'opening',file:path.basename(filename),archive,...origin,seal:{...seal,leaf,rendered},wake:null};
    need(goodRow(row));if(old)current.rows.splice(current.rows.indexOf(old),1);
    current.rows.push(row);putAt(file,current);return row;
   });
   return launch(w,x,r,allow,true);
  },
  offered,grant(w,cwd,label,ok){return lockDo(()=>{need(!load()&&same(w,liveWitness())&&v4(w.epoch)&&v4(w.standing)&&id(w.device)&&validLabel(label)&&ok());
   const x={v:1,owner,epoch:w.epoch,standing:w.standing,device:w.device,workspace:randomUUID(),cwd,stamp:workStamp(cwd),label,rows:[]};need(ok());putAt(file,x);return x.workspace;});},
  async revoke(expectedWorkspace,confirm){const before=lockDo(()=>{const x=load(true);need(x&&x.workspace===expectedWorkspace&&confirm(x)===true);
   const tomb=path.join(root,'retired-owned-'+x.workspace+'.json');need(!fs.existsSync(tomb));fs.renameSync(file,tomb);
   const d=fs.openSync(root,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}return new Set(x.rows.map(r=>r.sid));});
   for(const sid of before){const held=live.get(sid);if(held){try{await held.handle.dispose();}finally{live.delete(sid);}}}return true;},
  desktopScope(cwd,w){try{const x=load();return x&&x.cwd===cwd&&offered(w)?{workspace:x.workspace,label:x.label}:null;}catch{return null;}},
  holdsWriter(w,q,ch,t){try{return t?.channel===ch&&ready(w,q).held.handle.holdsWriter(t)===true;}catch{return false;}},
  async transferDesktop(w,q,old,t,ch,allow){
    need(t?.channel===old&&old!==ch&&old.current()&&ch.current()&&allow());
    const {held}=ready(w,q);const consistent=()=>old.current()&&ch.current()&&ready(w,q).held===held&&allow();
    const next=await held.handle.transferDesktop(t,ch,consistent);
    try{need(ch.current()&&ready(w,q).held===held&&held.handle.holdsWriter(next));return next;}
    catch(err){held.handle.disconnect(ch);throw err;}
  },
  inspectLocal(){const x=load(true);return x?{workspace:x.workspace,label:x.label}:null;},
  list(w){const x=load();need(x&&offered(w));return {version:1,workspace:x.workspace,label:x.label,sessions:x.rows.map(r=>dto(x,r))};},
  async create(w,{workspace,requestId},allow){need(v4(workspace)&&v4(requestId)&&allow());const a=lockDo(()=>{const x=selected(w,workspace),old=x.rows.find(r=>r.request===requestId);
   if(old)return {old:dto(x,old)};need(x.rows.length<16,'native_rpc_limit');const r={sid:randomUUID(),request:requestId,generation:randomUUID(),phase:'reserved',file:null,seal:null,wake:null};x.rows.push(r);need(allow());putAt(file,x);return{x,r};});
   return a.old??await launch(w,a.x,a.r,allow,false);},
  async wake(w,{workspace,session,generation,requestId},allow){need(v4(requestId)&&allow());const a=lockDo(()=>{const x=selected(w,workspace),r=x.rows.find(r=>r.sid===session);need(r);
   if(r.wake?.id===requestId){need(r.wake.generation===generation,'native_owned_stale');return {old:dto(x,r)};}need(r.generation===generation&&r.phase==='sleeping'&&r.seal&&r.file&&!live.has(r.sid),'native_owned_not_ready');
   r.phase='opening';r.wake={id:requestId,generation};need(allow());putAt(file,x);return{x,r};});return a.old??await launch(w,a.x,a.r,allow,true);},
  async read(w,body,valid){need(valid());const {held}=ready(w,body);const data=await held.handle.read(valid);need(valid()&&ready(w,body).held===held);
   return {version:1,workspace:body.workspace,session:body.session,generation:body.generation,...data};},
  async sweepRevoked(){for(const [sid,held] of [...live]){
    try{local();const x=readAt(path.join(root,'retired-owned-'+held.workspace+'.json'),true);
     if(!x||x.owner!==held.owner||x.workspace!==held.workspace||!same(held,x)||!Array.isArray(x.rows)||!x.rows.some(r=>r.sid===sid&&r.generation===held.gen))continue;
     if(live.get(sid)!==held)continue;live.delete(sid);await held.handle.dispose();
    }catch{/* Ambiguous storage/access: freeze writes via standing(); never terminate an unrelated process. */}}},
  release(w,body,channel,token){
    const {held}=ready(w,body);
    need(channel.current()&&token?.channel===channel&&held.handle.holdsWriter(token));
    held.handle.disconnect(channel);need(!held.handle.holdsWriter(token));
  },
  async claim(w,body,channel,takeover=false){need(channel.current()&&takeover===false);const {held}=ready(w,body);
   const token=await held.handle.claim(channel,{takeover,expectedGeneration:held.handle.generation});need(channel.current());return token;},
  async controls(w,body,channel,token,verb){
   need(token?.channel===channel&&channel.current()&&['models','model','goal','pauseGoal'].includes(verb));
   const {held}=ready(w,body);const out=await held.handle.controls(token,body,verb);need(channel.current()&&ready(w,body).held===held);
   return {version:1,workspace:body.workspace,session:body.session,generation:body.generation,...out};
  },
  async send(w,body,channel,token){need(token?.channel===channel&&channel.current());const {held}=ready(w,body);return held.handle.send(token,body.requestId,body.text);},
  async sleep(w,body,channel,token){need(token?.channel===channel&&channel.current());const {x,r,held}=ready(w,body),opt=args(w,x,r,channel.current);
   const checkpoint=await held.handle.checkpoint(token);await held.handle.stop(token);live.delete(r.sid);
   try{need(opt.authority()&&await stockClaimsReleased(omp,r.sid,opt.workspace)&&opt.authority());const seal=sealOwnedJournal(opt.sessionDir,path.join(opt.sessionDir,r.file),r.sid,opt.workspace,opt.archive);
   return patch(w,x.workspace,r.sid,r.generation,o=>{need(o.phase==='live'&&opt.authority());o.phase='sleeping';o.seal={...seal,...checkpoint};});}
   catch{try{patch(w,x.workspace,r.sid,r.generation,o=>{o.phase='uncertain';});}catch{}fail('native_owned_not_ready');}},
  disconnect(channel){for(const {handle} of live.values())handle.disconnect(channel);},
  async dispose(){for(const {handle} of live.values())await handle.dispose();live.clear();},
 });
}
