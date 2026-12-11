// SPDX-License-Identifier: Apache-2.0
// Human-initiated, read-only export of the current stock desktop branch.
// Private per-consent store; not the stock OMP session root and NOT a daemon worker.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {projectActiveContext} from './active-context.mjs';import {textProjection} from './native-saved-history.mjs';
const uuid=s=>typeof s==='string'&&s.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(s);
const stamp=s=>[s.dev,s.ino,s.nlink,s.uid,s.mode,s.size,s.mtimeNs,s.ctimeNs].join(':');
const safe=(s,dir)=>s.uid===BigInt(process.getuid())&&(s.mode&0o077n)===0n&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=96n*1024n);
const need=x=>{if(!x)throw Object.assign(Error('native_history_stale'),{code:'native_history_stale'});};
function parts(root,owner,scope,make=false){
 need(path.isAbsolute(root)&&uuid(owner)&&uuid(scope));let p=root;for(const v of ['mobile-owner-saves',owner,scope]){p=path.join(p,v);if(make&&!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});need(safe(fs.lstatSync(p,{bigint:true}),true));}return p;
}
export function ownerSaveIds(root,owner,scope){
 try{const p=parts(root,owner,scope),d=fs.opendirSync(p),ids=[];try{let f;while((f=d.readSync())){if(!f.isFile()||!f.name.endsWith('.json'))continue;const id=f.name.slice(0,-5);if(uuid(id))ids.push(id);if(ids.length>32)return [];}}finally{d.closeSync();}return ids;}catch{return [];}
}
export function ownerSaveMeta(root,owner,scope,id){
 if(!uuid(id))return null;
 try{const dir=parts(root,owner,scope),p=path.join(dir,id+'.json'),s=fs.lstatSync(p,{bigint:true});if(!safe(s,false))return null;
 return {path:p,tag:stamp(s),at:Number(s.mtimeNs/1000000n)};
 }catch{return null;}
}
export function readOwnerSave(root,owner,scope,id,tag){
 const m=ownerSaveMeta(root,owner,scope,id);need(m?.tag===tag);
 const fd=fs.openSync(m.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const s=fs.fstatSync(fd,{bigint:true});need(safe(s,false)&&stamp(s)===tag);
 const bytes=Buffer.alloc(Number(s.size)+1);try{let k=0;while(k<bytes.length){const n=fs.readSync(fd,bytes,k,bytes.length-k,null);if(!n)break;k+=n;}need(k===Number(s.size));
 const x=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes.subarray(0,k)));need(x?.v===1&&x.id===id&&x.owner===owner&&x.scope===scope&&Array.isArray(x.rows)&&x.rows.length<=30);
 let size=0;const rows=x.rows.map(r=>{need(r&&(r.role==='user'||r.role==='assistant')&&typeof r.text==='string'&&r.text.length<=2450);size+=Buffer.byteLength(r.text)+100;need(size<=48*1024);return {role:r.role,text:textProjection(r.text)};});
 need(stamp(fs.fstatSync(fd,{bigint:true}))===tag&&ownerSaveMeta(root,owner,scope,id)?.tag===tag);return rows;
 }finally{bytes.fill(0);}
 }finally{fs.closeSync(fd);}
}
export function saveOwnerBranch({root,owner,scope,manager,sid,leaf,still}){
 need(uuid(owner)&&uuid(scope)&&uuid(sid)&&still()&&manager.getSessionId()===sid&&manager.getLeafId()===leaf);
 const current=projectActiveContext(manager,sid);
 const rows=[];let size=0;
 for(const r of current.rows.slice(-30).reverse()){
   const text=textProjection(r.text.slice(0,2450).toWellFormed());
   if(!text)continue;size+=Buffer.byteLength(text)+100;if(size>48*1024)break;
   rows.push({role:r.role,text});
 }
 rows.reverse();if(!rows.length)return {count:0};
 const dir=parts(root,owner,scope,true);need(ownerSaveIds(root,owner,scope).length<25);
 const id=randomUUID(),dst=path.join(dir,id+'.json'),tmp=path.join(dir,'.saving-'+id);
 const check=()=>still()&&manager.getSessionId()===sid&&manager.getLeafId()===leaf&&parts(root,owner,scope)===dir;
 need(check());const fd=fs.openSync(tmp,'wx',0o600);
 try{try{fs.writeFileSync(fd,JSON.stringify({v:1,id,owner,scope,rows}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   need(check());fs.linkSync(tmp,dst);
 }finally{fs.unlinkSync(tmp);}
 if(!check()){fs.unlinkSync(dst);need(false);}
 return {count:rows.length};
}
