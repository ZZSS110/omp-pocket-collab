// SPDX-License-Identifier: Apache-2.0
// Local filesystem capability. No discovery, network, mutable path override or remote parameter.
import * as fs from "node:fs";
import {homedir} from "node:os";
import {dirname,join,isAbsolute,normalize} from "node:path";
import {randomUUID} from "node:crypto";
const fail=()=>{throw Object.assign(new Error("storage_unsafe"),{code:"storage_unsafe"});};
const yes=x=>{if(!x)fail();};
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(x);
const exact=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===k;
export const pocketRootPath=()=>join(homedir(),".omp-pocket","host-v1");
const marker="owner-v1.json";
const st=p=>fs.lstatSync(p,{throwIfNoEntry:false});
function chain(home){
  yes(process.platform==="linux"&&isAbsolute(home)&&normalize(home)===home&&home!=="/"&&!/[\x00-\x1f\x7f]/u.test(home));
  for(let d=home;;d=dirname(d)){
    const s=fs.lstatSync(d);
    yes(s.isDirectory()&&(s.uid===process.getuid()||s.uid===0)&&(!(s.mode&0o022)||(d!==home&&s.uid===0&&(s.mode&0o1000))));
    if(d===home)yes(s.uid===process.getuid());if(dirname(d)===d)break;
  }
}
function ownDir(f){const s=fs.lstatSync(f);yes(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700);}
function fileMeta(s){return s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o7777)===0o600;}
function shortRead(f,limit=320){
  const fd=fs.openSync(f,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const a=fs.fstatSync(fd);yes(fileMeta(a)&&a.size>0&&a.size<=limit);
    const buf=Buffer.alloc(limit+1);try{const n=fs.readSync(fd,buf,0,buf.length,0),b=fs.lstatSync(f);
      yes(n===a.size&&b.dev===a.dev&&b.ino===a.ino&&b.ctimeMs===a.ctimeMs);return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,n)));
    }finally{buf.fill(0);}
  }finally{fs.closeSync(fd);}
}
export function openPocketLayout({create=false}={}){
  const home=homedir(),root=pocketRootPath(),parent=dirname(root);
  chain(home);
  if(!st(parent)){
    if(!create)return null;
    try{fs.mkdirSync(parent,{mode:0o700});}catch(e){if(e.code!=="EEXIST")throw e;}
  }
  ownDir(parent);
  if(!st(root)){
    if(!create)return null;
    let fresh=false;try{fs.mkdirSync(root,{mode:0o700});fresh=true;}catch(e){if(e.code!=="EEXIST")throw e;}
    ownDir(root);
    if(fresh){
      const fd=fs.openSync(join(root,marker),"wx",0o600);
      try{fs.writeFileSync(fd,JSON.stringify({product:"omp-pocket",layout:1,owner:randomUUID()})+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    }
  }
  ownDir(root); // Existing unmarked, partially initialized or malformed directories are never adopted.
  const m=shortRead(join(root,marker));yes(exact(m,"layout,owner,product")&&m.product==="omp-pocket"&&m.layout===1&&uuid(m.owner));
  return Object.freeze({root,owner:m.owner});
}
export function verifyPocketRuntimeRoot(){try{return openPocketLayout()?.root??null;}catch{return null;}}
export function readPocketOwnerId(){try{return openPocketLayout()?.owner??null;}catch{return null;}}
export function requirePocketRuntimeRoot(){const root=verifyPocketRuntimeRoot();yes(root);return root;}
export function pocketDaemonFlags(root){
  return ["--port","0","--herdr","off","--token-file",join(root,"token"),"--registry-file",join(root,"sessions.json"),
    "--state-file",join(root,"daemon.json"),"--relay-dir",join(root,"relay"),"--session-dir",join(root,"mobile-sessions")];
}
// Legacy classification is advisory, not new authority. Read short *Pocket-only* non-secret markers.
// Never open the old relay credentials, key, native grant lists or bearer token file.
export function legacyPocketHint(){
  try{const home=homedir(),d=join(home,".omp-mobile");chain(home);if(!st(d))return "none";ownDir(d);
    try{const n=join(d,"native-collab");ownDir(n);const a=shortRead(join(n,"active-text.json"));
      if(exact(a,"epoch,scope,standing,version")&&a.version===1&&[a.epoch,a.scope,a.standing].every(uuid))return "previous-pocket";
    }catch{}
    try{const n=join(d,"relay");ownDir(n);const a=shortRead(join(n,"pocket-local-logout.json"));
      if(exact(a,"phase,scope,tag,v")&&a.v===1&&[a.scope,a.tag].every(x=>typeof x==="string"&&/^[0-9a-f]{64}$/u.test(x))&&["pending","out"].includes(a.phase))return "previous-pocket";
    }catch{}return "separate-or-unknown";
  }catch{return "separate-or-unknown";}
}
// Only the PID prefix, read one byte at a time; stop BEFORE any subsequent fields, which can include a bearer.
export function legacyProcessState(server,exe){
  const d=join(homedir(),".omp-mobile");if(!st(d))return "none";
  try{
    chain(homedir());const ds=fs.lstatSync(d);yes(ds.isDirectory()&&ds.uid===process.getuid()&&!(ds.mode&0o022));const p=join(d,"daemon.json");if(!st(p))return "none";
    const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    let pid;try{yes(fileMeta(fs.fstatSync(fd)));let s="";const b=Buffer.alloc(1);
      while(s.length<35&&fs.readSync(fd,b,0,1,null)===1){const c=b.toString("ascii");yes(' \r\n\t{"pid:0123456789,'.includes(c));s+=c;if(c===",")break;}
      const match=/^\s*\{\s*"pid"\s*:\s*([1-9]\d{0,8})\s*,$/u.exec(s);yes(match);pid=Number(match[1]);yes(pid>1);
    }finally{fs.closeSync(fd);}
    const proc="/proc/"+pid;if(!st(proc))return "none";yes(fs.lstatSync(proc).uid===process.getuid());
    // An unrelated verified running stock package is left alone. Never send a signal or a request here.
    const ctl=fs.openSync(proc+"/cmdline","r");let script;
    try{let arg="",fields=0;const b=Buffer.alloc(1);
      for(let n=0;n<8192&&fields<4&&fs.readSync(ctl,b,0,1,null)===1;n++){
        if(b[0]!==0){arg+=b.toString("latin1");continue;}
        if(fields>0&&arg!=="--no-env-file"&&arg!=="--no-install"){script=arg;break;}fields++;arg="";
      }
    }finally{fs.closeSync(ctl);}
    if(!isAbsolute(script??""))return "unclassified";
    if(script===server||script.endsWith("/node_modules/omp-pocket/daemon/src/server.mjs"))return "previous-pocket";
    if(/\/node_modules\/omp-mobile\/(?:daemon\/)?src\/server\.mjs$/u.test(script))return "separate-mobile";
    return "unclassified";
  }catch{return "unclassified";}
}
export function cleanPocketChildEnv(env){
  const out={...env};for(const k of Object.keys(out))if(k==="BUN_BE_BUN"||k.startsWith("OMP_POCKET_")||k.startsWith("OMP_MOBILE_"))delete out[k];return out;
}
export function takePocketLifetimeLease(){
  const {root,owner}=openPocketLayout(),p=join(root,"owner-run.lock");
  const fd=fs.openSync(p,"wx",0o600);let a;
  try{fs.writeFileSync(fd,JSON.stringify({owner,pid:process.pid})+"\n");fs.fsyncSync(fd);a=fs.fstatSync(fd);}
  finally{fs.closeSync(fd);}
  process.once("exit",()=>{try{const b=fs.lstatSync(p);if(b.dev===a.dev&&b.ino===a.ino&&b.ctimeMs===a.ctimeMs)fs.unlinkSync(p);}catch{}});
}
// Optional bounded owner diagnostics; never write output, a URL, account, key, token, or a request body.
export function notePocketOwnerEvent(event){
  if(!["ready","stopped","native-listener-unavailable"].includes(event))return;
  try{const root=requirePocketRuntimeRoot();const p=join(root,"owner-events.log");
    const fd=fs.openSync(p,fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK,0o600);
    try{const s=fs.fstatSync(fd);if(fileMeta(s)&&s.size<=16330)fs.writeSync(fd,new Date().toISOString()+" "+event+"\n");}finally{fs.closeSync(fd);}
  }catch{/* Diagnostic failures do not alter ownership. */}
}
