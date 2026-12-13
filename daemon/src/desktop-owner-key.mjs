// SPDX-License-Identifier: Apache-2.0
// Private local operator proof distinct from the transferable Mobile/relay bearer.
import fs from 'node:fs';import path from 'node:path';import {randomBytes,randomUUID} from 'node:crypto';
import {openPocketLayout} from './pocket-layout.mjs';
const assert=x=>{if(!x)throw Object.assign(Error('unavailable'),{code:'unavailable'});};
const file=r=>path.join(r,'desktop-owner-v1.json');
const check=(r,s)=>{const d=openPocketLayout();assert(d?.root===r&&d.owner===s.owner&&Number.isSafeInteger(s.pid)&&s.pid>0&&Number.isSafeInteger(s.startedAt)&&s.startedAt>0);};
const good=a=>a.isFile()&&a.uid===BigInt(process.getuid())&&a.nlink===1n&&(a.mode&0o7777n)===0o600n&&a.size>0n&&a.size<=512n;
function record(r){const p=file(r),fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const a=fs.fstatSync(fd,{bigint:true});assert(good(a));const b=Buffer.alloc(Number(a.size)+1);
   try{const n=fs.readSync(fd,b,0,b.length,0),end=fs.lstatSync(p,{bigint:true});assert(n===Number(a.size)&&good(end)&&end.dev===a.dev&&end.ino===a.ino&&end.ctimeNs===a.ctimeNs);
     const v=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(b.subarray(0,n)));
     assert(v&&Object.keys(v).sort().join(',')==='key,owner,pid,startedAt,v'&&v.v===1&&typeof v.key==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v.key));return v;
   }finally{b.fill(0);}
 }finally{fs.closeSync(fd);}}
export function readDesktopOwnerKey(root,s){check(root,s);const v=record(root);assert(v.owner===s.owner&&v.pid===s.pid&&v.startedAt===s.startedAt);return v.key;}
export function issueDesktopOwnerKey(root,s){check(root,s);assert(s.pid===process.pid);
 try{const old=record(root);assert(old.owner===s.owner);if(old.pid===s.pid&&old.startedAt===s.startedAt)return old.key;}catch(e){if(e.code!=='ENOENT')throw e;}
 const tmp=file(root)+'.'+randomUUID(),key=randomBytes(32).toString('base64url');
 const fd=fs.openSync(tmp,'wx',0o600);try{try{fs.writeFileSync(fd,JSON.stringify({v:1,owner:s.owner,pid:s.pid,startedAt:s.startedAt,key}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.renameSync(tmp,file(root));const d=fs.openSync(root,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
 }finally{try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
 return readDesktopOwnerKey(root,s);}
