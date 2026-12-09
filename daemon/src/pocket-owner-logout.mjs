// SPDX-License-Identifier: Apache-2.0
// Local-only sign-out. The DSH "revoke self" endpoint permanently revokes the
// host identity on single-account relays; it is intentionally NOT used here.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
const fail=(code='logout_storage')=>{throw Object.assign(new Error(code),{code});};
const need=(ok,code)=>{if(!ok)fail(code)};
const sha=s=>createHash('sha256').update(s).digest('hex');
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(s);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/u.test(s);
const tag=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const uid=()=>process.getuid();
function secureDir(p){
  need(path.isAbsolute(p)&&p===path.resolve(p)&&p!=='/');
  const dirs=[];for(let d=p;d!=='/';d=path.dirname(d))dirs.push(d);
  for(const d of dirs.reverse()){
    const s=fs.lstatSync(d);
    need(s.isDirectory()&&(s.uid===0||s.uid===uid())&&
      (!(s.mode&0o022)||d!==p&&s.uid===0&&(s.mode&0o1000))&&
      (d!==p||s.uid===uid()&&!(s.mode&0o077)));
  }
}
function privateData(file) {
  secureDir(path.dirname(file));
  const ok=s=>s.isFile()&&s.uid===BigInt(uid())&&s.nlink===1n&&(s.mode&0o077n)===0n&&s.size>0n&&s.size<65536n;
  let s;try{s=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
  need(ok(s));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  let buf;try{
    const first=fs.fstatSync(fd,{bigint:true});need(ok(first)&&tag(first)===tag(s));
    buf=Buffer.alloc(Number(s.size)+1);let n=0;
    while(n<buf.length){const k=fs.readSync(fd,buf,n,buf.length-n,n);if(!k)break;n+=k;}
    need(n===Number(s.size)&&tag(fs.fstatSync(fd,{bigint:true}))===tag(s)&&tag(fs.lstatSync(file,{bigint:true}))===tag(s));
    return {data:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n))),stamp:tag(s)};
  }finally{buf?.fill(0);fs.closeSync(fd);}
}
const syncDir=d=>{const fd=fs.openSync(d,fs.constants.O_RDONLY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
const put=(d,file,value)=>{
  secureDir(d);const temp=path.join(d,'.pocket-signout-'+randomUUID()),fd=fs.openSync(temp,'wx',0o600);
  try{try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd)}
    fs.renameSync(temp,file);syncDir(d);
  }finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
};
function remove(d,file,stamp){
  need(tag(fs.lstatSync(file,{bigint:true}))===stamp,'logout_changed');
  fs.unlinkSync(file);syncDir(d);
}
// A durable fence is bound to precisely one selected relay, public host ID/key
// and account (only a digest is stored). Never delete a foreign/malformed record.
export function pocketLogoutFiles({dir,origin,identity}){
  const u=new URL(origin);need(u.origin===origin&&u.protocol==='https:'&&uuid(identity.deviceId)&&
    typeof identity.publicKey==='string'&&identity.publicKey.length>=40,'logout_scope');
  const scope=sha(JSON.stringify(['pocket-local-logout-v1',origin,identity.deviceId,identity.publicKey]));
  const markFile=path.join(dir,'pocket-local-logout.json'),credFile=path.join(dir,'server-credentials.json');
  function stillThisHost(){
    const dev=privateData(path.join(dir,'device.json'))?.data;
    need(dev?.schemaVersion===1&&dev.deviceId===identity.deviceId&&dev.publicKey===identity.publicKey,'logout_scope');
  }
  function record(){
    stillThisHost();const r=privateData(credFile);if(!r)return;
    const c=r.data;need(c?.schemaVersion===1&&c.serverUrl===origin&&c.deviceId===identity.deviceId&&
      typeof c.accessToken==='string'&&c.accessToken.length>=16&&typeof c.refreshToken==='string'&&c.refreshToken.length>=16&&
      ['account','host_registration_code','owned_device','device_pairing'].includes(c.authorizationMethod),'logout_scope');
    need(c.account===undefined||typeof c.account==='string'&&c.account.length>0&&c.account.length<=254,'logout_scope');
    const eligible=c.authorizationMethod==='account'||c.authorizationMethod==='host_registration_code';
    return {kind:eligible?'account':'anonymous',tag:sha(JSON.stringify([scope,c.authorizationMethod,c.account??null])),stamp:r.stamp};
  }
  function marker(){
    stillThisHost();const r=privateData(markFile);if(!r)return;
    const m=r.data;need(m?.v===1&&m.scope===scope&&hex(m.tag)&&['pending','out'].includes(m.phase)&&Object.keys(m).length===4,'logout_scope');
    return {tag:m.tag,phase:m.phase,stamp:r.stamp};
  }
  return {record,marker,
    begin(tag){const m=marker(),r=record();need(!m||m.tag===tag,'logout_changed');
      need(r? r.kind==='account'&&r.tag===tag:!!m,'logout_changed');
      if(m?.phase!=='pending')put(dir,markFile,{v:1,scope,tag,phase:'pending'});
    },
    clear(tag){const m=marker(),r=record();need(m&&m.tag===tag,'logout_changed');
      if(r){need(r.kind==='account'&&r.tag===tag,'logout_changed');remove(dir,credFile,r.stamp);}
      need(!record(),'logout_pending');
    },
    finish(tag){const m=marker();need(m&&m.tag===tag&&!record(),'logout_pending');
      if(m.phase!=='out')put(dir,markFile,{v:1,scope,tag,phase:'out'});
    },
    restoreFailedLogin(previous){need(previous?.phase==='out'&&hex(previous.tag)&&!marker()&&!record(),'logout_pending');
      put(dir,markFile,{v:1,scope,tag:previous.tag,phase:'out'});},
    allowExplicitLogin(){const m=marker();need(m,'logout_pending');
      need(m.phase==='out'&&!record(),'logout_pending');remove(dir,markFile,m.stamp);return m;
    },
  };
}
// Bind every old SDK writer to its original immutable store generation. Closing a
// generation stops late saves/refreshes and waits for an already-started write.
export function fencedCredentialStore(base){
  let open=true;const writes=new Set();
  function write(method,arg){
    if(!open)return Promise.reject(Object.assign(new Error('logout_fenced'),{code:'logout_fenced'}));
    let task;try{task=Promise.resolve(base[method](arg));}catch(e){return Promise.reject(e);}
    writes.add(task);task.then(()=>writes.delete(task),()=>writes.delete(task));return task;
  }
  return {store:{
    load: (...a)=>base.load(...a),pairingHostOnly:()=>base.pairingHostOnly(),
    withRefreshLock: fn=>base.withRefreshLock(()=>{if(!open)fail('logout_fenced');return fn()}),
    restrictPairingHostOnly:()=>write('restrictPairingHostOnly'),save:x=>write('save',x),clear:()=>write('clear'),
  }, freeze(){open=false;return Promise.allSettled([...writes]);}};
}
export const logoutUuid=uuid;
