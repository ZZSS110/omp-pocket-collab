// SPDX-License-Identifier: Apache-2.0
// Owner-local enrollment and revocable grants for the private native Collab bridge.
// Do not expose the enrollment functions or policy.connect through any RPC route.
import {requirePocketRuntimeRoot} from "./pocket-layout.mjs";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createNativeCollabDiscovery } from "./native-collab-discovery.mjs";
import { exactAccountOrigin, namedAccountMetadata, verifyNamedPhone } from "./native-account-proof.mjs";

const DEFAULT_PORT=7466, TTL=8*60*60*1000, MAX_GRANTS=64, MAX_PEERS=128, MAX_BYTES=128*1024;
const obj=x=>!!x && typeof x==="object" && !Array.isArray(x);
const exact=(x,ks)=>obj(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const uuid=x=>typeof x==="string" && x.length===36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const instance=x=>typeof x==="string" && x.length>=8 && x.length<=64 && /^[a-z0-9][a-z0-9-]*$/.test(x) && !/^\d+$/.test(x);
const connection=x=>typeof x==="string" && x.length>=1 && x.length<=160 && /^[a-zA-Z0-9._:@-]+$/.test(x);
const generation=x=>Number.isSafeInteger(x) && x>=1;
const portOK=x=>Number.isInteger(x) && x>=1024 && x<=65535;
const accessOK=x=>x==="view"||x==="control";
const hash=x=>createHash("sha256").update(x).digest("hex");
const hex=x=>typeof x==="string"&&x.length===64&&/^[a-f0-9]+$/.test(x);
const fail=code=>{const e=new Error(code);e.code=code;throw e;};
const need=(ok,code="native_consent_invalid")=>{if(!ok)fail(code);};
export function nativeConsentPaths({dir,relayDir}={}) {
  return {dir:dir??path.join(requirePocketRuntimeRoot(),"native-collab"),relayDir:relayDir??path.join(requirePocketRuntimeRoot(),"relay")};
}
const configPath=d=>path.join(d,"consent.json");
// A local interactive confirmation pins what the operator actually saw, not
// whatever key happens to reuse the same deviceId while the terminal is waiting.
const pickerProofs=new WeakMap();
function safePath(p) {
  need(typeof p==="string" && path.isAbsolute(p) && p===path.normalize(p) && p!==path.parse(p).root &&
    p.length<3000 && !/[\u0000-\u001f\u007f]/u.test(p),"native_consent_storage");
}
function localUid(){need(typeof process.getuid==="function","native_consent_unsupported");return process.getuid();}
function directory(p,{create=false,privateLeaf=true}={}) {
  safePath(p);
  const me=localUid();
  // No symlinks, foreign owners or writable ancestors. Only an ancestor owned
  // by root with a sticky bit (e.g. /tmp in an isolated test) is an exception.
  const ancestors=[];for(let d=p;;d=path.dirname(d)){ancestors.push(d);if(path.dirname(d)===d)break;}
  for(const d of ancestors.reverse()){
    let st;
    try{st=fs.lstatSync(d);}catch(e){
      if(e?.code!=="ENOENT"||!create)throw e;
      // All preceding components have been checked; create only the missing suffix.
      try{fs.mkdirSync(d,{mode:0o700});}catch(m){if(m?.code!=="EEXIST")throw m;}
      st=fs.lstatSync(d);
    }
    need(st.isDirectory()&&(st.uid===0||st.uid===me) &&
      ((st.mode&0o022)===0 || (d!==p && st.uid===0 && (st.mode&0o1000)!==0)),"native_consent_storage");
    if(d===p && privateLeaf)need(st.uid===me&&(st.mode&0o077)===0,"native_consent_storage");
  }
}
// Verify the owner/links/perms of every source at each guard. Parsing/hashing is
// memoized only for the exact inode/mtime/ctime stamp, not for a time interval.
function privateJson(file,parse,cache) {
  directory(path.dirname(file));
  const fileMeta=st=>need(st.isFile() && st.uid===BigInt(localUid()) && (st.mode&0o077n)===0n &&
    st.nlink===1n && st.size>0n && st.size<=BigInt(MAX_BYTES),"native_consent_storage");
  const stamp=s=>[s.dev,s.ino,s.mtimeNs,s.ctimeNs,s.size].join(":");
  const stat=fs.lstatSync(file,{bigint:true});fileMeta(stat);
  const tag=stamp(stat),last=cache?.get(file);
  if(last?.tag===tag)return last.data;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const before=fs.fstatSync(fd,{bigint:true});fileMeta(before);
    need(stamp(before)===tag,"native_consent_storage");
    const buffer=Buffer.alloc(Number(before.size)+1);
    let used=0;
    try {
      for(;;){const n=fs.readSync(fd,buffer,used,buffer.length-used,used);if(n===0)break;used+=n;if(used===buffer.length)fail("native_consent_storage");}
      need(used===Number(before.size) && stamp(fs.fstatSync(fd,{bigint:true}))===tag &&
        stamp(fs.lstatSync(file,{bigint:true}))===tag,"native_consent_storage");
      let doc;try{doc=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,used)));}catch{fail("native_consent_storage");}
      const data=parse(doc);cache?.set(file,{tag,data});return data;
    }finally{buffer.fill(0);}
  }finally{fs.closeSync(fd);}
}
function pub(raw) {
  need(typeof raw==="string"&&raw.length===43&&/^[A-Za-z0-9_-]+$/.test(raw),"native_consent_pairing");
  const b=Buffer.from(raw,"base64url");
  need(b.length===32&&b.toString("base64url")===raw,"native_consent_pairing");return hash(b);
}
function hostPin(x) {
  need(x?.schemaVersion===1 && uuid(x.deviceId),"native_consent_pairing");
  return hash([x.deviceId,pub(x.publicKey)].join(":"));
}
function peerPins(x) {
  need(x?.schemaVersion===1&&Array.isArray(x.peers)&&x.peers.length<=MAX_PEERS,"native_consent_pairing");
  const seen=new Set(),result=new Map();
  for(const r of x.peers){
    need(obj(r)&&typeof r.deviceId==="string"&&!seen.has(r.deviceId),"native_consent_pairing");seen.add(r.deviceId);
    // Older pins with no account-scoped membership cannot authorize a native
    // guest. A current authenticated connection populates this local public record.
    if(!uuid(r.deviceId)||!connection(r.membershipId))continue;
    const digest=pub(r.publicKey), short=digest.slice(0,12).toUpperCase().match(/.{4}/g).join(" ");
    need(r.fingerprint===short && Number.isSafeInteger(r.trustedAt)&&r.trustedAt>=0,"native_consent_pairing");
    const name=typeof r.name==="string" && /^[\p{L}\p{N} ._-]{1,48}$/u.test(r.name)?r.name:"phone";
    result.set(r.deviceId,{id:r.deviceId,name,fingerprint:short,keyHash:digest,membershipId:r.membershipId,
      binding:hash(JSON.stringify([r.deviceId,digest,r.membershipId,r.trustedAt]))});
  }
  return result;
}
const readHost=(d,c)=>privateJson(path.join(d,"device.json"),hostPin,c);
const readPeers=(d,c)=>privateJson(path.join(d,"trusted-peers.json"),peerPins,c);
const tuple=(p,i,g)=>JSON.stringify([p,i,g]);
const OBSERVE_TTL=120000, MAX_LISTED=128, ACCOUNT_CHECK=25000, ACCOUNT_TTL=75000;
const credPath=d=>path.join(d,"server-credentials.json");
function localAccount(d,c){
  try{
    // The stock host sets a separate sticky restriction after anonymous pairing.
    // Absence alone isn't proof; named credentials plus positive TLS checks remain required.
    try{fs.lstatSync(path.join(d,"pairing-host-only.json"));return null;}catch(e){if(e?.code!=="ENOENT")return null;}
    return privateJson(credPath(d),namedAccountMetadata,c);
  }catch{return null;}
}
function standingValid(w){
  const core=["id","deviceId","binding","access","denied"];
  need((exact(w,core)||(exact(w,[...core,"accountBinding"])&&hex(w.accountBinding))) && uuid(w.id) && uuid(w.deviceId) && hex(w.binding) && accessOK(w.access) &&
    Array.isArray(w.denied) && w.denied.length<=MAX_LISTED,"native_consent_storage");
  const keys=new Set();
  for(const d of w.denied){
    need(exact(d,["instanceId","generation"]) && instance(d.instanceId) && generation(d.generation),"native_consent_storage");
    const k=tuple(w.id,d.instanceId,d.generation);need(!keys.has(k),"native_consent_storage");keys.add(k);
  }
}
function ownerConfig(x) {
  const base=["version","epoch","revision","port","hostBinding","grants"];
  const hasStanding=obj(x)&&Object.hasOwn(x,"trustedPhone");
  need(exact(x,hasStanding?[...base,"trustedPhone"]:base)&&x.version===1&&uuid(x.epoch)&&uuid(x.revision)&&portOK(x.port)&&hex(x.hostBinding)&&
    Array.isArray(x.grants)&&x.grants.length<=MAX_GRANTS,"native_consent_storage");
  const keys=new Set(), ids=new Set();
  for(const g of x.grants) {
    need(exact(g,["id","deviceId","binding","instanceId","generation","access","issuedAt","expiresAt"])&&
      uuid(g.id)&&uuid(g.deviceId)&&hex(g.binding)&&instance(g.instanceId)&&generation(g.generation)&&accessOK(g.access)&&
      Number.isSafeInteger(g.issuedAt)&&g.issuedAt>=0&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>g.issuedAt&&g.expiresAt-g.issuedAt<=TTL,
      "native_consent_storage");
    const key=tuple(g.deviceId,g.instanceId,g.generation);need(!keys.has(key)&&!ids.has(g.id),"native_consent_storage");
    keys.add(key);ids.add(g.id);
  }
  if(hasStanding)standingValid(x.trustedPhone);
  return x;
}
const readConfig=(d,c)=>privateJson(configPath(d),ownerConfig,c);
function withLock(dir,f,{create=false}={}) {
  directory(dir,{create});const lock=path.join(dir,"edit.lock");
  let fd;try{fd=fs.openSync(lock,"wx",0o600);}catch(e){if(e?.code==="EEXIST")fail("native_consent_busy");throw e;}
  try{return f();}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
function atomic(dir,x) {
  ownerConfig(x);
  const tmp=path.join(dir,".write-"+randomUUID());const fd=fs.openSync(tmp,"wx",0o600);
  try{fs.writeFileSync(fd,JSON.stringify(x)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(tmp,configPath(dir));}finally{try{fs.unlinkSync(tmp);}catch(e){if(e?.code!=="ENOENT")throw e;}}
  const d=fs.openSync(dir,fs.constants.O_RDONLY);try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
}
export function enableNativeCollab(opts={}) {
  const {dir,relayDir}=nativeConsentPaths(opts),port=opts.port??DEFAULT_PORT;
  need(portOK(port),"native_consent_port");const hostBinding=readHost(relayDir);
  return withLock(dir,()=>{
    let previous;try{previous=readConfig(dir);}catch(e){if(e?.code!=="ENOENT")throw e;}
    if(previous){need(previous.port===port && previous.hostBinding===hostBinding,"native_consent_disable_first");}
    else atomic(dir,{version:1,epoch:randomUUID(),revision:randomUUID(),port,hostBinding,grants:[]});
    return {relayPort:port,relayOrigin:"ws://127.0.0.1:"+port};
  },{create:true});
}
export async function listNativeCollabLocalRooms(executable="omp"){
  const local=Object.freeze({});return (await createNativeCollabDiscovery({executable,authorize:q=>q===local}).list(local)).hosts;
}
export async function grantNativeCollab(opts={},displayedStatus) {
  const {dir,relayDir}=nativeConsentPaths(opts),{deviceId,instanceId,generation:gen,access="view",executable="omp",list}=opts;
  need(uuid(deviceId)&&instance(instanceId)&&generation(gen)&&accessOK(access));
  // Direct, bounded local CLI inspection precedes the final synchronous
  // recheck. Never read/print a link, resolve an arbitrary ID, or persist a key.
  const prior=readConfig(dir);need(prior.hostBinding===readHost(relayDir),"native_consent_pairing");
  const initial=readPeers(relayDir).get(deviceId);need(initial,"native_consent_unpaired");
  if(displayedStatus!==undefined){
    const proof=pickerProofs.get(displayedStatus);
    need(proof && proof.epoch===prior.epoch && proof.revision===prior.revision && proof.pins.get(deviceId)===initial.binding,"native_consent_changed");
  }
  const rows=list ? await list() : await listNativeCollabLocalRooms(executable);
  const all=Array.isArray(rows)? rows:rows?.version===1?rows.hosts:null;
  need(Array.isArray(all)&&all.length<=128,"native_consent_room");
  const matches=all.filter(r=>r?.instanceId===instanceId);
  need(matches.length===1&&matches[0].generation===gen&&matches[0].relayConnected===true&&accessOK(matches[0].access)&&
    (access==="view"||matches[0].access==="control"),"native_consent_room");
  return withLock(dir,()=>{
    assertPocketSignIn(relayDir); const x=readConfig(dir),pin=readPeers(relayDir).get(deviceId),now=Date.now();
    need(x.epoch===prior.epoch&&x.revision===prior.revision&&x.hostBinding===readHost(relayDir)&&pin?.binding===initial.binding,"native_consent_changed");
    x.grants=x.grants.filter(g=>g.expiresAt>now&&!(g.deviceId===deviceId&&g.instanceId===instanceId&&g.generation===gen));
    need(x.grants.length<MAX_GRANTS,"native_consent_limit");
    const expiresAt=now+TTL;
    x.grants.push({id:randomUUID(),deviceId,binding:pin.binding,instanceId,generation:gen,access,issuedAt:now,expiresAt});
    x.revision=randomUUID();atomic(dir,x);return Object.freeze({instanceId,generation:gen,access,expiresAt});
  });
}
// Only a real host-owner UI may call these. The public display object is NOT
// itself evidence: the privately held WeakMap proof pins what the owner saw.
function displayedConfig(x,shown){
  const proof=pickerProofs.get(shown);
  need(proof && proof.epoch===x.epoch && proof.revision===x.revision,"native_consent_changed");
  return proof;
}
export function enableNativeTrustedPhone(opts={},displayedStatus){
  const {dir,relayDir}=nativeConsentPaths(opts),{deviceId,access="control"}=opts;
  need(uuid(deviceId)&&accessOK(access));
  return withLock(dir,()=>{
    assertPocketSignIn(relayDir); const x=readConfig(dir),proof=displayedConfig(x,displayedStatus),p=readPeers(relayDir).get(deviceId);
    need(x.hostBinding===readHost(relayDir)&&p&&proof.pins.get(deviceId)===p.binding,"native_consent_changed");
    const auth=localAccount(relayDir);
    need(auth&&auth.refreshUntil>Date.now()+30000&&p.membershipId===auth.marker&&
      auth.hostId===privateJson(path.join(relayDir,"device.json"),v=>v.deviceId)&&
      (opts.serverUrl===undefined||exactAccountOrigin(opts.serverUrl)===auth.origin),"native_consent_account");
    need(proof.accountBinding===auth.binding,"native_consent_changed");
    x.trustedPhone={id:randomUUID(),deviceId,binding:p.binding,accountBinding:auth.binding,access,denied:[]};
    // Older enrollment was live-only. Opt in only from the owner's updated local
    // confirmation. A new random standing ID always invalidates the previous receipt.
    if(opts.activeContext===true){
      const tmp=path.join(dir,".ctx-"+randomUUID()),fd=fs.openSync(tmp,"wx",0o600);
      try{
        try{fs.writeFileSync(fd,JSON.stringify({version:1,epoch:x.epoch,standing:x.trustedPhone.id,scope:randomUUID()})+"\n");fs.fsyncSync(fd);}
        finally{fs.closeSync(fd);}
        fs.renameSync(tmp,path.join(dir,"active-text.json"));
      }finally{try{fs.unlinkSync(tmp);}catch(e){if(e?.code!=="ENOENT")throw e;}}
    }
    x.revision=randomUUID();atomic(dir,x);return Object.freeze({deviceId,access});
  });
}
// History is an independent opt-in for one exact standing enrollment, never a
// side effect of an existing room or account grant. Kept separate for beta.5 readers.
function historyRecord(x){need(exact(x,["version","epoch","standing","scope"])&&x.version===1&&uuid(x.epoch)&&uuid(x.standing)&&uuid(x.scope),"native_consent_storage");return x;}
const historyPath=(d,mobile=false)=>path.join(d,mobile==="commands"?"live-commands.json":mobile?"pocket-mobile-read.json":"history.json");
function historyScope(d,epoch,rule,c,mobile=false){
  if(!rule)return null;
  try{const h=privateJson(historyPath(d,mobile),historyRecord,c);return h.epoch===epoch&&h.standing===rule.id?h.scope:null;}catch{return null;}
}
// A distinct owner decision for snapshots exported to this phone, not the full OMP archive.
export function setNativeMobileReadAccess(opts={}, shown){return setBoundReadAccess(opts,shown,true);}
export function setNativeCommandAccess(opts={},shown){return setBoundReadAccess(opts,shown,"commands");}
export function localCommandScope(opts={}){
  const {dir}=nativeConsentPaths(opts),w=getWorkspaceOwnerWitness(opts);
  return w?historyScope(dir,w.epoch,{id:w.standing},undefined,"commands"):null;
}
export function setNativeHistoryAccess(opts={},shown){return setBoundReadAccess(opts,shown,false);}
function setBoundReadAccess(opts,shown,mobile){
  const {dir,relayDir}=nativeConsentPaths(opts),{deviceId,enabled}=opts;need(uuid(deviceId)&&typeof enabled==="boolean");
  return withLock(dir,()=>{
    const x=readConfig(dir),display=displayedConfig(x,shown),w=x.trustedPhone;need(x.hostBinding===readHost(relayDir)&&w?.deviceId===deviceId,"native_consent_changed");
    // The picker is local and must represent the same underlying history ON/OFF revision.
    const prev=historyScope(dir,x.epoch,w,undefined,mobile);need((mobile==="commands"?display.commandScope:mobile?display.mobileScope:display.historyScope)===prev,"native_consent_changed");
    if(!enabled){try{fs.unlinkSync(historyPath(dir,mobile));}catch(e){if(e?.code!=="ENOENT")throw e;}return Object.freeze({enabled:false});}
    assertPocketSignIn(relayDir); const p=readPeers(relayDir).get(deviceId),auth=localAccount(relayDir);
    need(p&&p.binding===w.binding&&display.pins.get(deviceId)===p.binding&&auth&&auth.hostId===privateJson(path.join(relayDir,"device.json"),v=>v.deviceId)&&
      auth.binding===w.accountBinding&&auth.binding===display.accountBinding&&auth.refreshUntil>Date.now()+30000&&p.membershipId===auth.marker&&
      (opts.serverUrl===undefined||exactAccountOrigin(opts.serverUrl)===auth.origin),"native_consent_account");
    if(!prev){
      const h=historyRecord({version:1,epoch:x.epoch,standing:w.id,scope:randomUUID()});
      const tmp=path.join(dir,(mobile?".mobile-read-":".history-")+randomUUID()),fd=fs.openSync(tmp,"wx",0o600);
      try{try{fs.writeFileSync(fd,JSON.stringify(h)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,historyPath(dir,mobile));}
      finally{try{fs.unlinkSync(tmp);}catch(e){if(e?.code!=="ENOENT")throw e;}}
    }return Object.freeze({enabled:true});
  });
}
export function disableNativeTrustedPhone(opts={},displayedStatus){
  const {dir,relayDir}=nativeConsentPaths(opts);
  return withLock(dir,()=>{const x=readConfig(dir);displayedConfig(x,displayedStatus);
    need(x.hostBinding===readHost(relayDir),"native_consent_changed");
    if(!x.trustedPhone)return false;
    delete x.trustedPhone;x.revision=randomUUID();atomic(dir,x);return true;});
}
// A separate host-only destructive *narrowing* hook for real relay logout or
// device revoke, before any remote call. Do not install on the generic router.
export function revokeNativeTrustedPhoneForRelay(opts={}){
  const {dir}=nativeConsentPaths(opts),{deviceId}=opts;
  need(deviceId===undefined||uuid(deviceId));
  try{return withLock(dir,()=>{const x=readConfig(dir);
    if(!x.trustedPhone||(deviceId!==undefined&&x.trustedPhone.deviceId!==deviceId))return false;
    delete x.trustedPhone;x.revision=randomUUID();atomic(dir,x);return true;});}
  catch(e){if(e?.code==="ENOENT")return false;throw e;}
}
// Sign-out is not device revocation. Forget grants issued by this Pocket
// host/account, not the host identity, local phone pins, rooms or OMP sessions.
export function clearPocketAccessOnSignout(opts={}){
  const {dir,relayDir}=nativeConsentPaths(opts);
  try{return withLock(dir,()=>{const x=readConfig(dir);
    need(x.hostBinding===readHost(relayDir),"native_consent_changed");
    delete x.trustedPhone;x.grants=[];x.revision=randomUUID();atomic(dir,x);
    // A stale history.json has no authority without its unique standing ID.
    return true;
  });}catch(e){
    // An absent optional consent file is a no-op. A missing host key/failed
    // input while a real consent file is present is not successful revocation.
    if(e?.code==="ENOENT"&&!fs.lstatSync(configPath(dir),{throwIfNoEntry:false}))return false;throw e;
  }
}
function assertPocketSignIn(relayDir) {
  try { fs.lstatSync(path.join(relayDir,"pocket-local-logout.json")); }
  catch(e){if(e.code==="ENOENT")return;throw e;}
  fail("native_consent_account");
}
export function revokeNativeCollab(opts={}) {
  const {dir}=nativeConsentPaths(opts),{deviceId,instanceId,generation:gen}=opts;
  need(uuid(deviceId)&&instance(instanceId)&&generation(gen));return withLock(dir,()=>{
    const x=readConfig(dir),n=x.grants.length;
    x.grants=x.grants.filter(g=>!(g.deviceId===deviceId&&g.instanceId===instanceId&&g.generation===gen));
    let stood=false;
    if(x.trustedPhone?.deviceId===deviceId&&!x.trustedPhone.denied.some(r=>r.instanceId===instanceId&&r.generation===gen)){
      // An explicit revoke must not widen a manual grant back into the standing scope.
      // On bounded deny-list exhaustion revoke this standing policy rather than forget a denial.
      if(x.trustedPhone.denied.length>=MAX_LISTED)delete x.trustedPhone;
      else x.trustedPhone.denied.push({instanceId,generation:gen});
      stood=true;
    }
    // Also invalidate an in-flight grant when nothing had been published yet.
    x.revision=randomUUID();atomic(dir,x);return stood||n!==x.grants.length;
  });
}
export function disableNativeCollab(opts={}) {
  const {dir}=nativeConsentPaths(opts);
  try{return withLock(dir,()=>{try{fs.unlinkSync(configPath(dir));return true;}catch(e){if(e?.code==="ENOENT")return false;throw e;}});}
  catch(e){if(e?.code==="ENOENT")return false;throw e;}
}
export function getNativeConsentStatus(opts={}) {
  const {dir,relayDir}=nativeConsentPaths(opts);
  let x;try{x=readConfig(dir);}catch(e){if(e?.code!=="ENOENT")throw e;}
  if(x)need(x.hostBinding===readHost(relayDir),"native_consent_pairing");
  let pins;try{pins=readPeers(relayDir);}catch(e){if(e?.code!=="ENOENT")throw e;pins=new Map();}
  const now=Date.now(),auth=x?localAccount(relayDir):null;
  const scope=x?historyScope(dir,x.epoch,x.trustedPhone):null;
  const commandScope=x?historyScope(dir,x.epoch,x.trustedPhone,undefined,"commands"):null;
  const mobileScope=x&&historyScope(dir,x.epoch,x.trustedPhone,undefined,true);
  let activeContextEnabled=false;
  if(x?.trustedPhone){
    try{
      const active=privateJson(path.join(dir,"active-text.json"),historyRecord);
      activeContextEnabled=active.epoch===x.epoch&&active.standing===x.trustedPhone.id;
    }catch{} // A missing or invalid receipt never establishes existing consent.
  }
  const result={enabled:!!x,activeContextEnabled,commandsEnabled:!!commandScope,historyEnabled:!!scope,mobileEnabled:!!mobileScope,relayOrigin:x?"ws://127.0.0.1:"+x.port:null,
    devices:[...pins.values()].map(({id,name,fingerprint})=>({deviceId:id,name,fingerprint})),
    trustedPhone:x?.trustedPhone ? Object.freeze({deviceId:x.trustedPhone.deviceId,access:x.trustedPhone.access,
      paired:!!auth&&auth.refreshUntil>now&&auth.binding===x.trustedPhone.accountBinding&&pins.get(x.trustedPhone.deviceId)?.membershipId===auth.marker&&pins.get(x.trustedPhone.deviceId)?.binding===x.trustedPhone.binding}) : null,
    grants:(x?.grants??[]).filter(g=>g.issuedAt<=now&&g.expiresAt>now&&pins.get(g.deviceId)?.binding===g.binding)
      .map(({deviceId,instanceId,generation,access,expiresAt})=>({deviceId,instanceId,generation,access,expiresAt}))};
  if(x)pickerProofs.set(result,{historyScope:scope,mobileScope,commandScope,epoch:x.epoch,revision:x.revision,accountBinding:auth?.binding??null,pins:new Map([...pins].map(([id,p])=>[id,p.binding]))});
  return result;
}

// Protected current picker state for a local desktop snapshot, never handset input.
// Authority for the separately opted-in workspace. It is not a room or history permission.
// Called locally by the operator/worker only. Do not expose these identities over RPC.
export function getWorkspaceOwnerWitness(opts={}){
  try {
    const {dir,relayDir}=nativeConsentPaths(opts);assertPocketSignIn(relayDir);
    const x=readConfig(dir),r=x.trustedPhone;
    if(!r||r.access!=="control"||x.hostBinding!==readHost(relayDir))return null;
    const p=readPeers(relayDir).get(r.deviceId),a=localAccount(relayDir);
    if(!p||!a||(opts.serverUrl!==undefined&&exactAccountOrigin(opts.serverUrl)!==a.origin)||a.refreshUntil<=Date.now()||p.binding!==r.binding||r.accountBinding!==a.binding||p.membershipId!==a.marker)return null;
    return Object.freeze({epoch:x.epoch,standing:r.id,device:r.deviceId,fingerprint:p.fingerprint});
  }catch{return null;}
}
export function getMobileOwnerWitness(opts={}){
  const s=getNativeConsentStatus(opts),p=pickerProofs.get(s),t=s.trustedPhone;
  const device=s.devices.find(x=>x.deviceId===t?.deviceId);
  if(!s.mobileEnabled||!t?.paired||!device||!uuid(p?.mobileScope))return null;
  return {scope:p.mobileScope,deviceId:t.deviceId,fingerprint:device.fingerprint};
}
/** Root calls once per trusted host+relay identity; disable/malformed = no listener. */
export function loadNativeCollabOwnerOptions(opts={}) {
  const {dir,relayDir}=nativeConsentPaths(opts),cache=new Map();let boot;
  try {boot=readConfig(dir,cache);if(boot.hostBinding!==readHost(relayDir,cache))return undefined;}
  catch{return undefined;}
  const {epoch,port,hostBinding}=boot,slots=new Map(),devices=new Map(),witnesses=new WeakMap(),standingLeases=new WeakSet();
  // Not user input: local/in-process deterministic tests may provide a clock.
  const time=opts.now??Date.now;
  let stopped=false;
  function liveConfig(){assertPocketSignIn(relayDir);const x=readConfig(dir,cache);
    need(!stopped&&x.epoch===epoch&&x.port===port&&x.hostBinding===hostBinding&&readHost(relayDir,cache)===hostBinding);
    return x;
  }
  function retire(s){
    if(!s)return;slots.delete(s.peer);if(devices.get(s.deviceId)===s)devices.delete(s.deviceId);
    s.catalog.clear();for(const r of [...s.leases.values()])r.ctl.abort();s.leases.clear();
  }
  function bound(peer){
    const s=slots.get(peer);if(!s||stopped)return null;
    try {
      const x=liveConfig(),pin=readPeers(relayDir,cache).get(s.deviceId);
      if(peer?.peerDeviceId!==s.deviceId||peer.connectionId!==s.connectionId||pin?.binding!==s.binding){retire(s);return null;}
      const now=time(),grants=x.grants.filter(g=>g.deviceId===s.deviceId&&g.binding===s.binding&&g.issuedAt<=now&&g.expiresAt>now);
      const w=x.trustedPhone,matched=w?.deviceId===s.deviceId&&w.binding===s.binding;
      const auth=matched?localAccount(relayDir,cache):null;
      let liveChannel=false;
      if(matched&&pin){try{const ch=opts.channelBinding?.(peer);liveChannel=!!ch&&ch.deviceId===s.deviceId&&ch.membershipId===pin.membershipId&&pub(ch.identityKey)===pin.keyHash;}catch{}}
      const candidate=matched&&liveChannel&&auth&&auth.origin===exactAccountOrigin(opts.serverUrl)&&auth.refreshUntil>now&&
        w.accountBinding===auth.binding&&pin.membershipId===auth.marker?w:null;
      // Stamp lives in this Noise connection only. Revoking/relogin/account changes
      // cannot preserve standing work or a waiting send from the previous authority.
      if(s.pendingRule!==(candidate?.id??null)){
        s.pendingRule=candidate?.id??null;s.attestation=null;s.verifying=null;s.accountDiag=null;s.directoryDiag=null;
      }
      const a=s.attestation,rule=candidate&&auth.accessUntil>now&&a?.rule===candidate.id&&a.at<=now&&a.until>now?candidate:null;
      const matching=new Map(grants.map(g=>[g.id,g]));
      if(s.ruleId!==(rule?.id??null)){
        s.catalog.clear();s.ruleId=rule?.id??null;
        // One local CLI cache per authenticated connection + enrollment epoch.
        // A new owner choice must not consume an earlier policy's in-flight listing.
        s.directoryKey=rule?Object.freeze({}):null;
      }
      for(const [key,r] of s.catalog){
        if(!rule||r.issuedAt>now||r.expiresAt<=now||r.observedUntil<=now||
          rule.denied.some(d=>d.instanceId===r.instanceId&&d.generation===r.generation)||
          grants.some(g=>g.instanceId===r.instanceId&&g.generation===r.generation))s.catalog.delete(key);
        else matching.set(r.id,r);
      }
      for(const [key,r] of s.leases){
        const g=matching.get(r.id);
        if(!g||g.access!==r.scope||g.expiresAt!==r.lease.expiresAt||g.instanceId!==r.lease.instanceId||g.generation!==r.lease.generation){
          s.leases.delete(key);r.ctl.abort();
        }
      }
      return {s,grants,rule,candidate,auth,pin};
    }catch{retire(s);return null;}
  }
  const policy=Object.freeze({
    // Only the router factory called by the pinned Noise ConnectionController
    // may call this. Never construct peer from a request, HTTP/WS header or body.
    connect(peer){
      if(stopped||!obj(peer)||!uuid(peer.peerDeviceId)||!connection(peer.connectionId))return false;
      try {
        liveConfig();const pin=readPeers(relayDir,cache).get(peer.peerDeviceId);if(!pin)return false;
        if(slots.has(peer))return !!bound(peer);
        const old=devices.get(pin.id);if(old)retire(old);
        for(const entry of slots.values())if(entry.connectionId===peer.connectionId){retire(entry);return false;}
        if(slots.size>=32)return false;
        const s={peer,deviceId:pin.id,binding:pin.binding,connectionId:peer.connectionId,leases:new Map(),catalog:new Map(),ruleId:null,directoryKey:null,pendingRule:null,attestation:null,verifying:null,issued:0,applied:0};
        slots.set(peer,s);devices.set(pin.id,s);return true;
      }catch{return false;}
    },
    // Only an already selected and pinned phone may trigger checks. No network
    // calls for an unpaired peer, an arbitrary selector, imports, or idle startup.
    async prepareDirectory(peer){
      const b=bound(peer);if(!b?.candidate)return !!b?.grants.length;
      const {s,auth,pin,candidate:w}=b,now=time();
      if(b.rule&&s.attestation?.at+ACCOUNT_CHECK>now)return true;
      if(s.verifying?.rule===w.id)return s.verifying.promise;
      const ticket={rule:w.id};s.verifying=ticket;
      s.accountDiag={id:w.id,state:"verifying"};
      ticket.promise=(async()=>{
        let reason="relay_unavailable";
        const verified=await verifyNamedPhone({onFailure:value=>{reason=value;},serverUrl:opts.serverUrl,hostBinding,member:pin,metadata:auth,
          readCredential:()=>privateJson(credPath(relayDir),x=>x),refreshAccount:opts.refreshAccount,fetcher:opts.accountFetch,now:time});
        const q=bound(peer);
        if(!q||q.s!==s||s.verifying!==ticket||q.candidate?.id!==w.id||q.auth?.binding!==auth.binding)return false;
        const end=time();s.accountDiag={id:w.id,state:verified?"verified":"unverified",reason:verified?null:reason};s.attestation=verified?{rule:w.id,at:end,until:Math.min(end+ACCOUNT_TTL,q.auth.accessUntil,q.auth.refreshUntil)}:null;
        const live=bound(peer);return !!live&&(!!live.rule||live.grants.length>0);
      })().finally(()=>{if(s.verifying===ticket)s.verifying=null;});return ticket.promise;
    },
    async prepareWorkspace(peer,offered){
      const b=bound(peer),r=b?.candidate;
      if(!r||r.access!=="control"||typeof offered!=="function")return null;
      const w={epoch,standing:r.id,device:b.s.deviceId,fingerprint:b.pin.fingerprint};
      if(offered(w)!==true)return null; // no account request unless both local consents already exist
      await policy.prepareDirectory(peer);
      const ok=()=>{try{const q=bound(peer);return q?.s===b.s&&q.rule?.id===w.standing&&q.rule.access==="control"&&q.s.deviceId===w.device&&q.pin.fingerprint===w.fingerprint&&offered(w)===true;}catch{return false;}};
      return ok()?Object.freeze({...w,ok}):null;
    },
    async prepareHistory(peer){
      // A manual room grant never authorizes even a history file or account query.
      const b=bound(peer),scope=b?.candidate&&historyScope(dir,epoch,b.candidate,cache);if(!scope)return null;
      await policy.prepareDirectory(peer);
      const q=bound(peer);if(!q?.rule||q.s!==b.s||q.rule.id!==b.candidate.id||historyScope(dir,epoch,q.rule,cache)!==scope)return null;
      if(q.s.history?.scope!==scope || q.s.history?.key!==q.s.directoryKey){
        const key=q.s.directoryKey,h=Object.freeze({scope,key,ok:()=>{
          const now=bound(peer);
          return !!now?.rule && now.s===q.s && now.s.directoryKey===key && now.rule.id===q.rule.id && historyScope(dir,epoch,now.rule,cache)===scope;
        }});q.s.history=h;
      }return q.s.history;
    },
    async prepareMobile(peer){
      // Neither a room grant nor historic archive consent authorizes a Mobile record or account query.
      const b=bound(peer),scope=b?.candidate&&historyScope(dir,epoch,b.candidate,cache,true);if(!scope)return null;
      await policy.prepareDirectory(peer);
      const q=bound(peer);if(!q?.rule||q.s!==b.s||q.rule.id!==b.candidate.id||historyScope(dir,epoch,q.rule,cache,true)!==scope)return null;
      if(q.s.mobileRead?.scope!==scope || q.s.mobileRead?.key!==q.s.directoryKey){
        const key=q.s.directoryKey,h=Object.freeze({scope,key,ok:()=>{
          const now=bound(peer);
          return !!now?.rule && now.s===q.s && now.s.directoryKey===key && now.rule.id===q.rule.id && historyScope(dir,epoch,now.rule,cache,true)===scope;
        }});q.s.mobileRead=h;
      }return q.s.mobileRead;
    },
    // Status is safe for the local owner only; never sent via remote directory responses.
    standingStatus(){try{const w=liveConfig().trustedPhone;if(!w)return "disabled";const s=devices.get(w.deviceId);
      if(!s||!bound(s.peer)?.candidate)return "awaiting_phone";
      if(s.accountDiag?.id!==w.id)return "awaiting_verification";
      if(s.accountDiag.state==="verified"&&!bound(s.peer)?.rule)return "awaiting_verification";
      return s.accountDiag.state;}catch{return "unavailable";}},
    // Read-only, owner-local diagnostics: no credential/network requests, no
    // catalog enumeration, no device identifiers, no sessions, and no grants.
    // Scope all remembered details to this exact live Noise connection + enrollment.
    standingDiagnostics(){
      const out=(state,directory="not_requested")=>Object.freeze({state,directory});
      try{
        const w=liveConfig().trustedPhone;if(!w)return out("disabled");
        let pins;try{pins=readPeers(relayDir,cache);}catch(e){return out(e?.code==="ENOENT"?"pin_missing":"unavailable");}
        const pin=pins.get(w.deviceId);if(!pin)return out("pin_missing");
        if(pin.binding!==w.binding)return out("pin_changed");
        const now=time(),auth=localAccount(relayDir,cache);
        if(!auth||auth.refreshUntil<=now+30000)return out("host_login_required");
        if(auth.origin!==exactAccountOrigin(opts.serverUrl)||auth.binding!==w.accountBinding)return out("account_changed");
        if(pin.membershipId!==auth.marker)return out("unsupported_relay");
        let active=[];try{const v=opts.activeDeviceIds?.();if(Array.isArray(v)&&v.length<=128)active=v.filter(uuid);}catch{}
        const readChannel=s=>{try{return s?opts.channelBinding?.(s.peer):null;}catch{return null;}};
        const selected=devices.get(w.deviceId),ch=readChannel(selected);
        if(!selected||!ch){
          if(active.includes(w.deviceId))return out("native_channel_unavailable");
          if(active.some(id=>id!==w.deviceId))return out("other_phone_connected");
          for(const ss of slots.values())if(ss.deviceId!==w.deviceId&&readChannel(ss)?.deviceId===ss.deviceId)return out("other_phone_connected");
          return out("awaiting_phone");
        }
        if(selected.binding!==w.binding||selected.peer?.peerDeviceId!==w.deviceId||selected.peer.connectionId!==selected.connectionId||ch.deviceId!==w.deviceId||
           ch.membershipId!==pin.membershipId)return out("channel_mismatch");
        try{if(pub(ch.identityKey)!==pin.keyHash)return out("channel_mismatch");}catch{return out("channel_mismatch");}
        const q=selected.accountDiag;
        if(selected.pendingRule!==w.id||q?.id!==w.id)return out("awaiting_verification");
        if(q.state==="verifying")return out("verifying");
        if(q.state==="unverified"){
          const known=["relay_unavailable","unsupported_relay","account_rejected","account_changed","channel_mismatch"];
          return out(known.includes(q.reason)?q.reason:"unavailable");
        }
        const a=selected.attestation;
        if(q.state!=="verified"||!a||a.rule!==w.id||a.at>now||a.until<=now||auth.accessUntil<=now)return out("awaiting_verification");
        const d=selected.directoryDiag;
        return out("verified",d?.id===w.id?(d.at<=now&&d.at+OBSERVE_TTL>now?d.state:"stale"):"not_requested");
      }catch{return out("unavailable");}
    },
    // For diagnostics only. Results are recorded for the active approved phone,
    // never inferred from a list sent before enrollment, another guest or a caller parameter.
    markDirectory(peer,state){if(!["rooms","empty","query_failed"].includes(state))return;
      const s=slots.get(peer),id=s?.attestation?.rule;
      if(s&&id&&s.ruleId===id&&s.accountDiag?.state==="verified")s.directoryDiag={id,at:time(),state};
    },
    canDiscover(peer){const b=bound(peer);return !!b&&(!!b.rule||b.grants.length>0);},
    // The router takes this capability BEFORE asking the trusted local directory.
    // A result from before opt-in, key rotation, reconnect or a newer result
    // cannot stamp new rows. There is no remotely accessible mutation route.
    beginDirectory(peer){const b=bound(peer);if(!b||(!b.rule&&!b.grants.length))return null;
      const witness=Object.freeze({directoryKey:b.s.directoryKey});witnesses.set(witness,{s:b.s,rule:b.rule?.id??null,seq:++b.s.issued});return witness;},
    observeDirectory(peer,rows,witness){
      const m=witnesses.get(witness);witnesses.delete(witness);
      const b=bound(peer);if(!m||!b||m.s!==b.s||m.rule!==(b.rule?.id??null)||m.seq<=b.s.applied)return false;
      b.s.applied=m.seq;
      if(!Array.isArray(rows)||rows.length>MAX_LISTED){b.s.catalog.clear();bound(peer);return false;}
      if(!b.rule)return true;
      const prev=b.s.catalog,next=new Map(),ids=new Set(),duplicates=new Set(),now=time();
      for(const r of rows){if(!instance(r?.instanceId))continue;if(ids.has(r.instanceId))duplicates.add(r.instanceId);ids.add(r.instanceId);}
      for(const r of rows){
        if(!instance(r?.instanceId)||duplicates.has(r.instanceId)||!generation(r.generation)||!accessOK(r.access)||r.relayConnected!==true||
          b.rule.denied.some(d=>d.instanceId===r.instanceId&&d.generation===r.generation)||
          b.grants.some(g=>g.instanceId===r.instanceId&&g.generation===r.generation))continue;
        const key=tuple(r.instanceId,r.generation,r.access),access=b.rule.access==="control"&&r.access==="control"?"control":"view";
        const last=prev.get(key);
        // Object identity is stable while *the same grant* is being refreshed.
        const g=last??{id:randomUUID(),instanceId:r.instanceId,generation:r.generation,access,issuedAt:now,expiresAt:now+TTL};
        g.observedUntil=Math.min(now+OBSERVE_TTL,g.expiresAt);next.set(key,g);
      }
      b.s.catalog=next;bound(peer);return true;
    },
    isStandingLease(lease){return standingLeases.has(lease);},
    liveCommandScope(peer){
      const q=bound(peer);
      return q?.rule?.access==="control"?historyScope(dir,epoch,q.rule,cache,"commands"):null;
    },
    activeContextProof(peer,lease){
      if(!standingLeases.has(lease)||lease.peer!==peer)return null;
      const scope=()=>{
        try{
          const q=bound(peer);if(!q?.rule||!q.s.leases.size||lease.signal.aborted)return null;
          if(![...q.s.leases.values()].some(r=>r.lease===lease))return null;
          const record=privateJson(path.join(dir,"active-text.json"),historyRecord,cache);
          return record.epoch===epoch&&record.standing===q.rule.id?record.scope:null;
        }catch{return null;}
      },s=scope();return s ? Object.freeze({ok:()=>scope()===s}) : null;
    },
    authorize(peer,selection,access){
      if(!instance(selection?.instanceId)||!generation(selection.generation)||!accessOK(selection.access)||!accessOK(access))return null;
      const b=bound(peer);if(!b)return null;
      const manual=b.grants.find(r=>r.instanceId===selection.instanceId&&r.generation===selection.generation);
      const g=manual??b.s.catalog.get(tuple(selection.instanceId,selection.generation,selection.access));if(!g)return null;
      const effective=g.access==="control"&&selection.access==="control"&&(manual||access==="control")?"control":"view";
      if(access==="control"&&effective!=="control")return null;
      const key=tuple(g.id,selection.access,effective),last=b.s.leases.get(key);if(last)return last.lease;
      const ctl=new AbortController(),lease=Object.freeze({peer,instanceId:g.instanceId,generation:g.generation,access:effective,expiresAt:g.expiresAt,signal:ctl.signal});
      if(!manual)standingLeases.add(lease);b.s.leases.set(key,{id:g.id,scope:g.access,ctl,lease});return lease;
    },
    disconnect(peer){retire(slots.get(peer));},
    stop(){stopped=true;for(const s of slots.values())retire(s);cache.clear();},
  });
  return Object.freeze({relayPort:port,relayOrigin:"ws://127.0.0.1:"+port,policy});
}

// Local terminal UX only: no implicit "first" choice with multiple candidates,
// no numeric/PID lookup, no blank/default consent, no raw free-form titles.
export async function pickNativeOwnerGrant({devices,rooms,access="view",ask,write}) {
  need(accessOK(access)&&Array.isArray(devices)&&devices.length<=MAX_PEERS&&Array.isArray(rooms)&&rooms.length<=128&&
    typeof ask==="function"&&typeof write==="function");
  const choices=rooms.filter(r=>instance(r?.instanceId)&&generation(r.generation)&&r.relayConnected===true&&accessOK(r.access)&&
    (access==="view"||r.access==="control"));
  need(devices.length>0,"native_consent_unpaired");need(choices.length>0,"native_consent_room");
  async function pick(label,values,render) {
    write(label+":");for(let i=0;i<values.length;i++)write("  "+(i+1)+". "+render(values[i]));
    if(values.length===1)return values[0];
    const answer=await ask("Choose 1-"+values.length+" (blank cancels): ");
    if(typeof answer!=="string"||answer==="")return null;
    need(/^[1-9][0-9]{0,2}$/.test(answer)&&Number(answer)<=values.length,"native_consent_invalid");
    return values[Number(answer)-1];
  }
  const phone=await pick("Locally paired phone",devices,p=>p.deviceId+" | "+p.name+" | "+p.fingerprint);if(!phone)return null;
  const room=await pick("Native room (instance | generation | host access)",choices,r=>r.instanceId+" | "+r.generation+" | "+r.access);if(!room)return null;
  write("Share ONLY "+room.instanceId+" generation "+room.generation+" with "+phone.deviceId+" ("+phone.fingerprint+"), "+access+" for 8 hours.");
  if(await ask("Type yes to grant (anything else cancels): ")!=="yes")return null;
  return {deviceId:phone.deviceId,instanceId:room.instanceId,generation:room.generation,access};
}
