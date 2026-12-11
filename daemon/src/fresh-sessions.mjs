// SPDX-License-Identifier: Apache-2.0
// Local-owner opt-in. Call ONLY from the existing pinned-Noise peer router (never bearer HTTP).
// This component has no process/terminal input, resume, kill, shell or takeover method.
import {cleanPocketChildEnv} from "./pocket-layout.mjs";
import * as fs from 'node:fs';
import * as path from 'node:path';
import {homedir} from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';

const MAX_WORKSPACES=16, MAX_SLOTS=16, MAX_FILE=32768;
const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const peer = s => typeof s === 'string' && /^[a-zA-Z0-9._:@-]{1,160}$/.test(s);
const rec = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const only = (x, keys) => rec(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));
const safeName = s => typeof s==='string' && s.length>=1 && s.length<=80 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s) && s.trim()===s;
const safePath = s => typeof s==='string' && s.length<3000 && path.isAbsolute(s) && path.normalize(s)===s && !/[\u0000-\u001f\u007f#;]/u.test(s);
const hash = s => createHash('sha256').update(s).digest('hex');
class Rejection extends Error { constructor(code){super(code);this.code=code;} }
const reject = c => {throw new Rejection(c);};
const uid = () => {if(typeof process.getuid!=='function') reject('unsupported');return process.getuid();};
const status={denied:403,invalid:400,workspace_missing:404,request_missing:404,sharing_off:409,busy:409,limit:429,unsupported:501,unavailable:503};
const blocked = () => reject('denied');

function privateDir(dir) {
  if(!safePath(dir)||fs.realpathSync(dir)!==dir) blocked();
  const stat=fs.lstatSync(dir), me=uid();
  if(!stat.isDirectory()||stat.uid!==me||(stat.mode & 0o077)!==0) blocked();
  // If the directory itself is replaced, private children and its tmux socket are not trusted.
  let p=path.dirname(dir);
  for(;;) {
    const st=fs.lstatSync(p);
    if(!st.isDirectory()||![0,me].includes(st.uid)||
      ((st.mode&0o022)!==0 && !(st.uid===0 && (st.mode&0o1000)!==0))) blocked();
    if(p===path.dirname(p)) break;
    p=path.dirname(p);
  }
}
function readJson(p) {
  const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const s=fs.fstatSync(f);
    if(!s.isFile()||s.uid!==uid()||(s.mode & 0o077)!==0||s.size>MAX_FILE) blocked();
    const b=Buffer.alloc(MAX_FILE+1);
    const n=fs.readSync(f,b,0,b.length,0);
    if(n>MAX_FILE) blocked();
    try {return JSON.parse(b.toString('utf8',0,n));} catch {blocked();}
  } finally {fs.closeSync(f);}
}
function writeJsonAtomic(dir,target,obj) {
  const tmp=path.join(dir,'.write-'+randomUUID());
  const fd=fs.openSync(tmp,'wx',0o600);
  try {
    fs.writeFileSync(fd,JSON.stringify(obj)+'\n');fs.fsyncSync(fd);
  } catch(e) {fs.unlinkSync(tmp);throw e;} finally {fs.closeSync(fd);}
  fs.renameSync(tmp,target);
  const d=fs.openSync(dir,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
}
function policy(dir) {
  try{privateDir(dir);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  let x;try{x=readJson(path.join(dir,'allow.json'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!only(x,['version','tmux','omp','workspaces'])||x.version!==1||!safePath(x.omp)||!safePath(x.tmux)||
      !Array.isArray(x.workspaces)||x.workspaces.length>MAX_WORKSPACES) blocked();
  const ids=new Set();
  for(const w of x.workspaces) {
    if(!only(w,['id','label','cwd','dev','ino','peers'])||!uuid(w.id)||ids.has(w.id)||!safeName(w.label)||
        !safePath(w.cwd)||!(/^\d{1,32}$/.test(w.dev))||typeof w.dev!=='string'||typeof w.ino!=='string'||
        !(/^\d{1,32}$/.test(w.ino))||!Array.isArray(w.peers)||w.peers.length>32||!w.peers.every(peer)) blocked();
    ids.add(w.id);
  }
  return x;
}
function checkedWorkspace(w) {
  if(fs.realpathSync(w.cwd)!==w.cwd) blocked();
  const st=fs.statSync(w.cwd,{bigint:true});
  if(!st.isDirectory()||st.dev.toString()!==w.dev||st.ino.toString()!==w.ino) blocked();
  // Only expressly trusted workspaces. Do not launch project-local configuration from an
  // other-user/group-writable path where a different account could place startup hooks.
  // This is not a sandbox: same-uid edits and repository code are the stated trust boundary.
  const me=uid();let p=w.cwd;
  for(;;) {
    const st=fs.lstatSync(p);
    if(!st.isDirectory()||![0,me].includes(st.uid)||
      ((st.mode&0o022)!==0 && !(p!==w.cwd && st.uid===0 && (st.mode&0o1000)!==0))) blocked();
    if(p===path.dirname(p))break;p=path.dirname(p);
  }
  if(w.cwd===path.parse(w.cwd).root) blocked();
}
function checkedBin(file) {
  if(!safePath(file)||fs.realpathSync(file)!==file) blocked();
  const s=fs.statSync(file);
  if(!s.isFile()||!(s.mode&0o111)||!([0,uid()].includes(s.uid))||(s.mode&0o022)) blocked();
  // An otherwise-good executable inside a replaceable directory is still untrusted.
  for(let p=path.dirname(file);;) {
    const st=fs.lstatSync(p); if(!st.isDirectory()||![0,uid()].includes(st.uid)||
      ((st.mode&0o022)!==0 && !(st.uid===0 && (st.mode&0o1000)!==0))) blocked();
    if(p===path.dirname(p)) break;p=path.dirname(p);
  }
}
function withLock(dir, fn){
  const lock=path.join(dir,'admission.lock');
  try{fs.mkdirSync(lock,{mode:0o700});}catch(e){if(e.code==='EEXIST')reject('busy');throw e;}
  // Strictly synchronous: no await, network or child process while holding this lock.
  try{return fn();}finally{fs.rmdirSync(lock);}
}
function slotName(i){return 'launch-'+i+'.json';}
function validateReceipt(x){
  if(!only(x,['version','peerHash','requestId','workspaceId','sessionId','state'])||x.version!==1||
      typeof x.peerHash!=='string'||!/^[a-f0-9]{64}$/.test(x.peerHash)||!uuid(x.requestId)||
      !uuid(x.workspaceId)||!uuid(x.sessionId)||!['unknown','starting'].includes(x.state))blocked();
  return x;
}
function receiptFor(dir,wid,pid,id) {
  const pHash=hash(pid);
  for(let i=0;i<MAX_SLOTS;i++){
    let r;try{r=validateReceipt(readJson(path.join(dir,slotName(i))));}catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(r.peerHash===pHash&&r.requestId===id){
      if(r.workspaceId!==wid) return null; return r;
    }
  }
  return null;
}
function reserve(dir,wid,pid,id) {
  const pHash=hash(pid);
  return withLock(dir,()=>{
    let free=-1;
    for(let i=0;i<MAX_SLOTS;i++){
      const p=path.join(dir,slotName(i));let s;
      try{s=validateReceipt(readJson(p));}catch(e){
        if(e.code!=='ENOENT')throw e;if(free===-1)free=i;continue;
      }
      if(s.peerHash===pHash&&s.requestId===id){
        if(s.workspaceId!==wid) reject('invalid');
        return {old:true,s,index:i};
      }
    }
    if(free<0)reject('limit');
    const s={version:1,peerHash:pHash,requestId:id,workspaceId:wid,sessionId:randomUUID(),state:'unknown'};
    writeJsonAtomic(dir,path.join(dir,slotName(free)),s); // durable *before* a process might have started
    return {old:false,s,index:free};
  });
}
function specFor(dir,policy,w,sessionId) {
  const run=path.join(dir,'room-'+sessionId);
  fs.mkdirSync(run,{mode:0o700}); // never reuse a directory, even on host UUID collision
  const sessions=path.join(run,'transcripts');fs.mkdirSync(sessions,{mode:0o700});
  const overlay=path.join(run,'local-config.yml');
  // Native public-relay autostart is not needed: the installed Pocket extension publishes
  // this TUI over its already configured Noise relay. CLI overlays are scoped to this process.
  fs.writeFileSync(overlay,'collab:\n  autoStart: "off"\n',{flag:'wx',mode:0o600});
  const socket=path.join(dir,'managed.tmux');
  if(Buffer.byteLength(socket)>100) reject('unsupported');
  // tmux receives multiple command arguments -> exec argv directly, not sh -c.
  // All executable paths / working directories come from local file; IDs are minted server-side.
  return {file:policy.tmux,args:['-f','/dev/null','-S',socket,'new-session','-d','-s','omp-'+sessionId,'-c',w.cwd,
    policy.omp,'--session-dir',sessions,'--session-id',sessionId,'--config',overlay,'--approval-mode','always-ask-cached']};
}
function launch(spec) {
  // The daemon may run via the official OMP binary with BUN_BE_BUN=1. The child must be an OMP TUI, not Bun.
  const childEnv=cleanPocketChildEnv(process.env);delete childEnv.TMUX;delete childEnv.TMUX_PANE;
  return new Promise((ok,bad)=>execFile(spec.file,spec.args,{
    timeout:7000,windowsHide:true,maxBuffer:32768,shell:false,cwd:'/',
    // OMP lives in its own detached tmux server, unrelated to any caller's active tmux client.
    env:childEnv,
  },e=>e?bad(new Error('start unconfirmed')):ok()));
}
function exactPath(url,p){return url.pathname===p&&url.search==='';}
const output=(status,body)=>({status,body});
export const isLifecyclePath=p=>p==='/collab/workspaces'||p.startsWith('/collab/workspaces/');

export class FreshSessions {
  // This constructor is local-only. Never deserialize a policy/binary/callback from the network.
  constructor(dir,{launchFresh=launch,canPublish=()=>false}={}){this.dir=dir;this.launchFresh=launchFresh;this.canPublish=canPublish;}
  async handle({peerDeviceId,isCurrent,url,method,body}) {
    try{
      const live=()=>{if(!peer(peerDeviceId)||typeof isCurrent!=='function'||isCurrent()!==true)blocked();};
      live();
      if(!url||typeof url.pathname!=='string'||url.search!=='') reject('invalid');
      const cfg=policy(this.dir);
      const visible=(cfg?.workspaces||[]).filter(w=>w.peers.includes(peerDeviceId));
      if(exactPath(url,'/collab/workspaces')&&method==='GET'&&!body) {
        return output(200,{version:1,workspaces:visible.map(({id,label})=>({id,label}))});
      }
      const lookup=/^\/collab\/workspaces\/([a-f0-9-]{36})\/requests\/([a-f0-9-]{36})$/.exec(url.pathname);
      if(lookup){
        if(!uuid(lookup[1])||!uuid(lookup[2])||method!=='GET'||body)reject('invalid');
        if(!visible.some(x=>x.id===lookup[1]))reject('workspace_missing');
        const r=receiptFor(this.dir,lookup[1],peerDeviceId,lookup[2]);
        if(!r)reject('request_missing');
        return output(200,{version:1,id:r.requestId,sessionId:r.sessionId,state:r.state});
      }
      const m=/^\/collab\/workspaces\/([a-f0-9-]{36})\/sessions$/.exec(url.pathname);
      if(!m||!uuid(m[1])||method!=='POST'||typeof body!=='string'||Buffer.byteLength(body)>160) reject('invalid');
      let b;try{b=JSON.parse(body);}catch{reject('invalid');}
      if(!only(b,['id'])||!uuid(b.id))reject('invalid');
      const w=visible.find(x=>x.id===m[1]);if(!w)reject('workspace_missing');
      if(this.canPublish()!==true) reject('sharing_off');
      checkedWorkspace(w);checkedBin(cfg.tmux);checkedBin(cfg.omp);
      const ticket=reserve(this.dir,w.id,peerDeviceId,b.id);
      const answer=()=>output(202,{version:1,id:b.id,sessionId:ticket.s.sessionId,state:ticket.s.state});
      if(ticket.old)return answer();
      // No await between final auth/policy+pin check and the single child launch.
      const fresh=policy(this.dir),target=fresh?.workspaces.find(x=>x.id===w.id&&x.peers.includes(peerDeviceId));
      live();
      if(!target||fresh.omp!==cfg.omp||fresh.tmux!==cfg.tmux||target.cwd!==w.cwd||target.ino!==w.ino||target.dev!==w.dev)blocked();
      checkedWorkspace(target);checkedBin(fresh.omp);checkedBin(fresh.tmux);
      if(this.canPublish()!==true) reject('sharing_off');
      const spec=specFor(this.dir,fresh,target,ticket.s.sessionId);
      try{
        await this.launchFresh(spec);
        ticket.s.state='starting'; // tmux accepted; this is not evidence that OMP's TUI already went live
        writeJsonAtomic(this.dir,path.join(this.dir,slotName(ticket.index)),ticket.s);
      }catch{ticket.s.state='unknown';}
      live();return answer();
    }catch(e){
      const code=e instanceof Rejection?e.code:'unavailable';
      return output(status[code]||503,{code,error:code}); // no cwd, command, socket, raw error, or token
    }
  }
}

// Local configuration helper; not reachable from handle(). Realpath-canonicalize only
// host-supplied values at enrollment. Later launches verify the directory dev/inode again.
export function enrollLocal(dir,{peerId,label,cwd,omp,tmux}) {
  privateDir(dir);
  if(!peer(peerId)||!safeName(label)||![cwd,omp,tmux].every(x=>typeof x==='string'&&path.isAbsolute(x))) blocked();
  const wPath=fs.realpathSync(cwd),o=fs.realpathSync(omp),t=fs.realpathSync(tmux);
  if(!safePath(wPath)) blocked();
  checkedBin(o);checkedBin(t);
  const st=fs.statSync(wPath,{bigint:true});
  const entry={id:randomUUID(),label,cwd:wPath,dev:st.dev.toString(),ino:st.ino.toString(),peers:[peerId]};
  checkedWorkspace(entry);
  return withLock(dir,()=>{
    const x=policy(dir)||{version:1,omp:o,tmux:t,workspaces:[]};
    if(x.omp!==o||x.tmux!==t) blocked();
    const existing=x.workspaces.find(w=>w.cwd===wPath);
    if(existing){
      if(existing.label!==label||existing.dev!==entry.dev||existing.ino!==entry.ino) blocked();
      if(!existing.peers.includes(peerId)){if(existing.peers.length>=32)reject('limit');existing.peers.push(peerId);}
    }else{
      if(x.workspaces.length>=MAX_WORKSPACES)reject('limit');
      x.workspaces.push(entry);
    }
    writeJsonAtomic(dir,path.join(dir,'allow.json'),x);return existing?.id??entry.id;
  });
}


// Safe default for the dedicated fresh-room adapter. Matches the installed
// Pocket extension's local opt-in state; read it at admission, never cache it.
export function ownerAutoShareEnabled(){
  try{
    const xdg=process.env.XDG_CONFIG_HOME;
    const root=xdg&&path.isAbsolute(xdg)?xdg:path.join(homedir(),'.config');
    const dir=path.join(root,'omp-mobile-live');privateDir(dir);
    const p=readJson(path.join(dir,'policy.json'));
    return rec(p)&&p.v===1&&p.enabled===true&&['prompt','view'].includes(p.access)&&
      typeof p.revision==='string'&&/^[a-f0-9]{32}$/.test(p.revision);
  }catch{return false;}
}

