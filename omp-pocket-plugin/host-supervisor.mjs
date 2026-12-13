// SPDX-License-Identifier: Apache-2.0
// Explicit local-only ownership checks. Importing this module does not start a process,
// change files or contact an account. The phone never receives the owner bearer.
import {openPocketLayout,pocketRootPath,legacyPocketHint,legacyProcessState,pocketDaemonFlags} from "../daemon/src/pocket-layout.mjs";
import fs from 'node:fs';
import {desktopPaths,checkDesktopRequest,checkDesktopReply} from './desktop-contract.mjs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { checkDefaultHistoryLayout } from '../daemon/src/history-layout.mjs';

const GUARDED_SHA = 'bff6430ff6e8bc8ee4f940696626e34417332d465b3049ba7613ae354c9157a8';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const trouble = (code) => Object.assign(new Error(code), { code });
function requireThat(value, code) { if (!value) throw trouble(code); }
const known = new Set(['desktop_not_ready','desktop_unsupported','desktop_changed','desktop_conflict','desktop_uncertain','legacy_pocket_running','legacy_owner_unverified','owner_lock','origin_required','origin_mismatch','invalid_origin','not_running','unsupported','existing_daemon','storage_unsafe','busy','host_changed','start_failed','unavailable','auth_failed','identity_invalid','invalid_input','read_only','native_unavailable','guard_unavailable','credentials_invalid','auth_unknown','logout_changed','logout_stopped','logout_unsupported','logout_pending','logout_unavailable','logout_anonymous']);
function redacted(error, otherwise = 'unavailable') {return trouble(known.has(error?.code) ? error.code : otherwise);}
export function httpsOrigin(value) {
  requireThat(typeof value === 'string' && value.length > 0 && value.length < 2048 && !/[\s\\\u0000-\u001f\u007f]/u.test(value), 'invalid_origin');
  let u; try { u = new URL(value); } catch { throw trouble('invalid_origin'); }
  requireThat(u.protocol === 'https:' && u.hostname && !u.username && !u.password && !u.hash && !u.search && u.pathname === '/' && /^https:\/\/[^/?#@]+\/?$/iu.test(value), 'invalid_origin');
  return u.origin;
}
function chooseOrigin(requested,saved,active) {
  let out;
  for(const candidate of [requested,saved,active]) {
    if(candidate == null) continue;
    const v = httpsOrigin(candidate);
    if(out != null && out !== v) throw trouble('origin_mismatch');
    out = v;
  }
  return out;
}
function plain(x) {return x !== null && typeof x === 'object' && !Array.isArray(x);}
function lockTag(s) {return [s.dev,s.ino,s.ctimeNs,s.size].join(':');}
function pathOK(p) {return typeof p==='string' && path.isAbsolute(p) && p===path.normalize(p) && !/[\0\r\n]/.test(p); }
function maybeStat(p,opts) {try{return fs.lstatSync(p,opts);}catch(e){if(e.code==='ENOENT') return;throw e;}}
function ownerDirs(p,create=false,privateLeaf=true) {
  requireThat(pathOK(p),'storage_unsafe'); const uid=process.getuid(); let cur='/';
  for(const part of p.split('/').filter(Boolean)) {
    cur=path.join(cur,part); let st=maybeStat(cur);
    if(!st && create){try{fs.mkdirSync(cur,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;} st=maybeStat(cur);}
    if(!st) return false;
    const tmp=st.uid===0 && (st.mode&0o1000)!==0 && cur!==p;
    requireThat(st.isDirectory() && (st.uid===0 || st.uid===uid) && (!(st.mode&0o022)||tmp),'storage_unsafe');
    if(cur===p) requireThat(st.uid===uid && (!privateLeaf || !(st.mode&0o077)),'storage_unsafe');
  }
  return true;
}
function privateMeta(st) {
  requireThat(st && st.isFile() && st.uid===BigInt(process.getuid()) && st.nlink===1n && !(st.mode&0o077n) && st.size<=1024n*1024n,'storage_unsafe');
}
function privateRecord(p, wantJson=true) {
  if(!ownerDirs(path.dirname(p),false,false)) return;
  const ref=maybeStat(p,{bigint:true}); if(!ref)return;
  privateMeta(ref); if(!wantJson)return true;
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  let buf;
  try{
    const start=fs.fstatSync(fd,{bigint:true}); privateMeta(start); requireThat(lockTag(start)===lockTag(ref),'storage_unsafe');
    buf=Buffer.alloc(Number(start.size)+1); let n=0;
    while(n<buf.length){const k=fs.readSync(fd,buf,n,buf.length-n,null); if(!k)break;n+=k;}
    requireThat(n===Number(start.size) && lockTag(fs.fstatSync(fd,{bigint:true}))===lockTag(start) && lockTag(fs.lstatSync(p,{bigint:true}))===lockTag(start),'storage_unsafe');
    try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n)));}catch{throw trouble('storage_unsafe');}
  }finally{buf?.fill(0);fs.closeSync(fd);}
}
function uuid(x){return typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);}
function validAccount(x){return typeof x==='string' && x.length>0 && x.length<=254 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(x);}
function safeState(raw){
  requireThat(plain(raw)&&Number.isSafeInteger(raw.pid)&&raw.pid>1,'storage_unsafe');
  const {pid}=raw;
  let url,pair;try{url=new URL(raw.url);pair=new URL(raw.pair);}catch{throw trouble('storage_unsafe');}
  requireThat(typeof raw.url==='string' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(raw.url) && url.port && pair.protocol==='omp-mobile:' && pair.host==='pair' && !pair.pathname && !pair.username && !pair.password && !pair.hash && [...pair.searchParams.keys()].sort().join(',')==='token,url' && pair.searchParams.get('url')===raw.url,'existing_daemon');
  const token=pair.searchParams.get('token');
  requireThat(typeof token==='string' && /^[A-Za-z0-9._~+\/=-]{16,512}$/.test(token),'storage_unsafe');
  return {pid,owner:raw.pocketOwner,url:url.origin,port:Number(url.port),token,origin:raw.relay ? httpsOrigin(raw.relay) : null,startedAt:raw.startedAt};
}
function selectPid(raw) {
  if(raw===undefined)return;
  requireThat(plain(raw)&&Number.isSafeInteger(raw.pid)&&raw.pid>1,'storage_unsafe');
  const st=maybeStat('/proc/'+raw.pid); if(!st) return;
  requireThat(st.uid===process.getuid(),'existing_daemon');
  // A zombie cannot accept traffic. Fail closed rather than reusing its stale address.
  return safeState(raw);
}
function ownsPort(pid,port) {
  const sockets=new Set();
  try{
    for(const l of fs.readFileSync('/proc/'+pid+'/net/tcp','utf8').trim().split('\n').slice(1)){
      const a=l.trim().split(/\s+/);
      if(a[1]?.toUpperCase()==='0100007F:'+port.toString(16).toUpperCase().padStart(4,'0') && a[3]==='0A') sockets.add('socket:['+a[9]+']');
    }
    if(sockets.size!==1)return false;
    for(const fd of fs.readdirSync('/proc/'+pid+'/fd')){
      try{if(sockets.has(fs.readlinkSync('/proc/'+pid+'/fd/'+fd))) return true;}catch(e){if(e.code!=='ENOENT')throw e;}
    }
  }catch{return false;}
  return false;
}
function checkProcess(state,server,exe,omp,root) {
  try{
    if(fs.lstatSync('/proc/'+state.pid).uid!==process.getuid() || fs.realpathSync('/proc/'+state.pid+'/exe')!==fs.realpathSync(exe)) throw 0;
    const args=fs.readFileSync('/proc/'+state.pid+'/cmdline','utf8').split('\0').filter(Boolean);
    // An unrelated process with an identical basename or server script as a later argument is not our daemon.
    let index=1; if(args[index]==='--no-env-file')index++; if(args[index]==='--no-install')index++;
    if(!path.isAbsolute(args[index]??'') || fs.realpathSync(args[index])!==fs.realpathSync(server)) throw 0;
    const tail=args.slice(index+1);
    const flags=pocketDaemonFlags(root);
    if(tail.length!==9+flags.length || !flags.every((v,i)=>tail[9+i]===v) || tail[0]!=='--host' || tail[1]!=='127.0.0.1' || tail[2]!=='--relay' || httpsOrigin(tail[3])!==state.origin || tail[4]!=='--no-qr' || tail[5]!=='--cwd' || !pathOK(tail[6]) || tail[7]!=='--omp' || tail[8]!==omp) throw 0;
    if(!ownsPort(state.pid,state.port)) throw 0;
  }catch{throw trouble('existing_daemon');}
}
function sameInstance(a,b) {
  return !!a && !!b && a.owner===b.owner && a.pid===b.pid && a.startedAt===b.startedAt && a.origin===b.origin && a.url===b.url && a.token===b.token;
}

async function localRpc(state, route, data, ownerKey) {
  const {request}=await import('node:http');
  const desk=Object.values(desktopPaths).includes(route);
  requireThat(desk ? typeof ownerKey==="string"&&/^[A-Za-z0-9_-]{43}$/u.test(ownerKey) : ownerKey===undefined,"read_only");
  requireThat(desk || route==='/status' || route==='/relay/login' || route==='/relay/pocket-logout','invalid_input');
  // No proxy, DNS, redirect, ambient account or credentials in a URL. Always one IPv4 loopback request.
  const method=data===undefined?'GET':'POST'; const body=data===undefined?undefined:Buffer.from(JSON.stringify(data),'utf8');
  return await new Promise((resolve,reject)=>{
    let finished=false, req, timer; const chunks=[];let count=0;
    function done(err,value){if(finished)return;finished=true;clearTimeout(timer);for(const b of chunks)b.fill(0);body?.fill(0); err?reject(err):resolve(value);}
    try{
      req=request({protocol:'http:',hostname:'127.0.0.1',port:state.port,path:route,method,agent:false,
        headers:{'authorization':'Bearer '+state.token,'x-omp-mobile-probe':'1',...(desk?{'x-omp-pocket-desktop-owner':ownerKey}:{}),'accept':'application/json',...(body?{'content-type':'application/json','content-length':String(body.byteLength)}:{})}},rsp=>{
        if(rsp.statusCode!==200){rsp.resume();done(trouble(desk?(rsp.statusCode===412?'desktop_not_ready':rsp.statusCode===409?'desktop_conflict':rsp.statusCode===403?'desktop_changed':'desktop_uncertain'):route==='/relay/login'?([400,401,403,409].includes(rsp.statusCode)?'auth_failed':'auth_unknown'):'unavailable')); return;}
        rsp.on('data',b=>{count+=b.length;if(count>(route===desktopPaths.read?524288:32768)){req.destroy();done(trouble('unavailable'));return;}chunks.push(Buffer.from(b));});
        rsp.on('error',()=>done(trouble(route==='/relay/login'?'auth_unknown':'unavailable')));
        rsp.on('end',()=>{if(finished)return;const bytes=Buffer.concat(chunks);try{done(null,JSON.parse(bytes.toString('utf8')));}catch{done(trouble('unavailable'));}finally{bytes.fill(0);}});
      });
      req.on('error',()=>done(trouble(route==='/relay/login'?'auth_unknown':'unavailable')));
      timer=setTimeout(()=>{req.destroy();done(trouble(route==='/relay/login'?'auth_unknown':'unavailable'));},data?25000:4500);
      req.end(body);
    }catch{done(trouble('unavailable'));}
  });
}
const diagStates = new Set([
  "disabled","awaiting_phone","other_phone_connected","native_channel_unavailable","pin_missing","pin_changed",
  "channel_mismatch","host_login_required","account_changed","unsupported_relay",
  "awaiting_verification","verifying","verified","relay_unavailable","account_rejected","unavailable",
]);
const diagDirectories = new Set(["not_requested","empty","rooms","query_failed","stale"]);
function projectStandingDiagnostic(value) {
  if (!plain(value) || !diagStates.has(value.state) || !diagDirectories.has(value.directory)) return undefined;
  return Object.freeze({state:value.state,directory:value.directory});
}
function ompFor(exe) {
  if(pathOK(exe)&&/^omp(?:-[0-9][\w.-]*)?$/u.test(path.basename(exe)))return exe;
  // Never substitute a different CLI found through PATH or a standalone Bun/Node.
}
export function createLocalHostRuntime({root=ROOT,home=homedir(),omp}={}) {
  const dir=pocketRootPath(),relay=path.join(dir,'relay'),native=path.join(dir,'native-collab');
  const server=path.join(root,'daemon/src/server.mjs'),exe=process.execPath;
  const modules={}; const moduleFile=async (key,rel)=>modules[key]??=await import(pathToFileURL(path.join(root,rel)).href);
  const statePath=path.join(dir,'daemon.json'),credentialPath=path.join(relay,'server-credentials.json');
  const current=(create=false)=>{requireThat(home===homedir(),'storage_unsafe');return openPocketLayout({create});};
  const checkedState=()=>{
    const layout=current();if(!layout)return;

    const s=selectPid(privateRecord(statePath));
    if(s){requireThat(s.owner===layout.owner,'existing_daemon');checkProcess(s,server,exe,omp??ompFor(exe),dir);
      const lease=privateRecord(path.join(dir,'owner-run.lock'));requireThat(lease?.pid===s.pid&&lease?.owner===layout.owner,'existing_daemon');}
    return s;
  };
  function saved(){
    if(!current())return;
    const c=privateRecord(credentialPath);if(c===undefined)return;
    const id=privateRecord(path.join(relay,'device.json'));
    requireThat(plain(c)&&c.schemaVersion===1&&uuid(c.deviceId)&&id?.deviceId===c.deviceId&&typeof c.accessToken==='string'&&c.accessToken.length>=16&&typeof c.refreshToken==='string'&&c.refreshToken.length>=16,'credentials_invalid');
    return {origin:httpsOrigin(c.serverUrl),deviceId:c.deviceId};
  }
  function assertCurrent(old){const s=checkedState();requireThat(sameInstance(s,old),'host_changed');return s;}
  async function summary(state,origin) {
    const rec=saved(); chooseOrigin(origin,rec?.origin);
    const local=assertCurrent(state), row=await localRpc(local,'/status');
    assertCurrent(state);
    // This authenticated additive field exists only in the new package process with
    // OMP_POCKET_PLUGIN_HOST=1 and its origin-bound/no-redirect relay client.
    requireThat(typeof row?.nativeReady==='boolean' && row.pocketOwner===state.owner,'existing_daemon');
    requireThat(row?.pid===state.pid && row?.startedAt===state.startedAt && Number.isInteger(row.busySessions) && row.busySessions>=0 && plain(row.relay),'host_changed');
    if(row.nativeReady)requireThat(Number.isInteger(row.nativePort)&&row.nativePort>=1024&&row.nativePort<=65535&&![7390,7466].includes(row.nativePort)&&ownsPort(state.pid,row.nativePort),'native_unavailable');
    const q=row.relay;requireThat(httpsOrigin(q.server)===origin,'origin_mismatch');
    requireThat(typeof q.paired==='boolean' && typeof q.online==='boolean','unavailable');
    // Don't relog into a blank/unrelated device because persisted credentials are unreadable.
    if(rec) requireThat(q.paired && q.deviceId===rec.deviceId,'credentials_invalid');
    const after=saved(); if(after)requireThat(q.paired&&after.origin===origin&&after.deviceId===q.deviceId,'credentials_invalid');
    const standingDiagnostics = projectStandingDiagnostic(row.standingDiagnostics);
    return Object.freeze({
      server:origin,running:true,paired:q.paired,online:q.online,nativeReady:row.nativeReady===true,
      ...(row.ownedDesktopTransfer===1?{ownedDesktopTransfer:1}:{}),
      ...(row.ownedWorkspaceSetup===true?{ownedWorkspaceSetup:true}:{}),
      ...(row.mobileReadSupported===true?{mobileReadSupported:true}:{}),
      ...(row.autoSessionSharingSupported===true?{autoSessionSharingSupported:true}:{}),
      ...(row.historySupported===true?{historySupported:true}:{}),
      ...(['pending','unavailable'].includes(row.pocketLogout?.state)?{localSignout:row.pocketLogout.state}:{}),
      ...(diagStates.has(row.standingStatus)||row.standingStatus==="unverified"?{standingStatus:row.standingStatus}:{}),
      ...(standingDiagnostics?{standingDiagnostics}:{}),
      ...(validAccount(q.account)?{account:q.account}:{}),
    });
  }
  async function logoutView(state,origin){
    // This capability is absent on the old destructive self-revoking daemon.
    // Never fall back to /relay/logout, a phone URL, a PID signal, or a raw unlink.
    const before=saved();chooseOrigin(origin,before?.origin);const s=assertCurrent(state);
    const row=await localRpc(s,'/status');
    assertCurrent(s);
    requireThat(row?.pid===s.pid&&row.pocketOwner===s.owner&&row.startedAt===s.startedAt&&typeof row.nativeReady==='boolean'&&
      plain(row.relay)&&httpsOrigin(row.relay.server)===origin,'host_changed');
    const r=row.relay,v=row.pocketLogout;
    requireThat(v?.v===1,'logout_unsupported');
    requireThat(typeof v.ticket==='string'&&/^[A-Za-z0-9_-]{43}$/u.test(v.ticket)&&
      ['none','account','anonymous','pending','out'].includes(v.state),'logout_unavailable');
    const after=saved();chooseOrigin(origin,after?.origin);
    requireThat(typeof r.paired==='boolean'&&typeof r.online==='boolean'&&
      (!after||after.deviceId===r.deviceId)&&(!before||before.deviceId===r.deviceId),'logout_changed');
    if(['none','out'].includes(v.state))
      requireThat(!before&&!after&&!r.paired&&!r.online&&r.connected===0,'logout_pending');
    else if(v.state!=='pending')requireThat(!!before&&!!after&&r.paired,'logout_changed');
    return Object.freeze({state:v.state,ticket:v.ticket});
  }
  async function locked(fn) {
    const legacy=legacyProcessState(server,exe);
    if(legacy==="previous-pocket")throw trouble("legacy_pocket_running");
    if(legacy==="unclassified")throw trouble("legacy_owner_unverified");
    current(true);
    const lock=path.join(dir,'pocket-plugin-setup.lock');let fd;
    try{fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);}
    catch(e){throw trouble(e.code==='EEXIST'?'busy':'storage_unsafe');}
    try{return await fn();}finally{
      const a=fs.fstatSync(fd,{bigint:true}),b=maybeStat(lock,{bigint:true});fs.closeSync(fd);
      if(b&&a.dev===b.dev&&a.ino===b.ino) fs.unlinkSync(lock);
    }
  }
  async function prepare(){
    requireThat(process.versions.bun && path.isAbsolute(exe) && pathOK(omp??ompFor(exe)),'unsupported');
    requireThat(current()?.root===dir,"storage_unsafe");
    const bits=fs.readFileSync(path.join(root,'daemon/vendor/dsh-remote-host-guarded.mjs'));
    requireThat(createHash('sha256').update(bits).digest('hex')===GUARDED_SHA,'guard_unavailable');
    ownerDirs(dir,false,true); ownerDirs(relay,true); ownerDirs(path.join(dir,'tmp'),true);
    for(const name of ['token','sessions.json','daemon.json','owner-run.lock'])privateRecord(path.join(dir,name),false);
    for(const name of ['device.json','device.key','server-credentials.json','trusted-peers.json','pairing-host-only.json'])privateRecord(path.join(relay,name),false);
    const {IdentityStore}=await moduleFile('dsh','daemon/vendor/dsh-remote-host.mjs');
    const idStore=new IdentityStore({directory:relay,role:'host'});
    try {
      if(!(await idStore.loadExisting())){
        // A retained pin or enrollment record must never be orphaned by silently minting a fresh key.
        requireThat(!privateRecord(credentialPath,false)&&!privateRecord(path.join(relay,'trusted-peers.json'),false),'identity_invalid');
        await idStore.loadOrCreate('OMP Pocket on '+hostname().replace(/\.local$/,''));
      }
    }catch{throw trouble('identity_invalid');}
    const consent=await moduleFile('consent','daemon/src/native-collab-consent.mjs');
    // Attempts to overwrite corrupt grants/epoch/identity fail closed. No room is granted by enabling.
    consent.getNativeConsentStatus({dir:native,relayDir:relay}); // Validate existing record only; the actual listener creates a new port.
  }
  async function launch(origin,cwd) {
    requireThat(pathOK(cwd) && fs.statSync(cwd).isDirectory(),'invalid_input');
    await prepare(); requireThat(!checkedState(),'existing_daemon');
    requireThat(omp===undefined||fs.realpathSync(omp)===fs.realpathSync(exe),'unsupported');
    const selected=saved();chooseOrigin(origin,selected?.origin);
    requireThat(!privateRecord(path.join(dir,'owner-run.lock'),false),'owner_lock');
    const env={HOME:home,TMPDIR:path.join(dir,'tmp'),BUN_BE_BUN:'1',OMP_POCKET_PLUGIN_HOST:'1'};
    for(const name of ['PATH','LANG','LC_ALL','LC_CTYPE','TZ','XDG_CACHE_HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','SSL_CERT_FILE','SSL_CERT_DIR','TERM','USER','LOGNAME'])
      if(typeof process.env[name]==='string')env[name]=process.env[name];
    if(checkDefaultHistoryLayout({home,env:process.env}))
      env.OMP_POCKET_HISTORY_LAYOUT='default-v1';
    const args=['--no-env-file','--no-install',server,'--host','127.0.0.1','--relay',origin,'--no-qr','--cwd',cwd,'--omp',omp??ompFor(exe),...pocketDaemonFlags(dir)];
    // Existing daemon implementation writes pairing links to stdout; never save or display this output.
    const child=spawn(exe,args,{cwd:dir,env,detached:true,stdio:'ignore'});let ended=false;
    child.once('error',()=>{ended=true;});child.once('exit',()=>{ended=true;});child.unref();
    const deadline=Date.now()+20000;while(!ended && Date.now()<deadline){
      let s;try{s=checkedState();}catch(e){if(e?.code!=='storage_unsafe')throw e;}
      if(s){requireThat(s.pid===child.pid,'existing_daemon');await summary(s,origin);return s;}
      await delay(180);
    }
    throw trouble('start_failed');
  }
  return {
    compatible(){return process.platform==='linux' && typeof process.getuid==='function';},
    saved, state:checkedState, launch, lock:locked, summary,logoutView,
    legacyHint:legacyPocketHint,
    offlineLogoutPending(){if(!current())return false;const m=privateRecord(path.join(relay,'pocket-local-logout.json'));return m!==undefined&&m?.phase!=='out';},
    async desktop(s,op,params,here){
      requireThat(Object.hasOwn(desktopPaths,op)&&here()===true,"desktop_changed");
      const data=checkDesktopRequest(op,params), old=assertCurrent(s);
      const {readDesktopOwnerKey}=await moduleFile("desktop-key","daemon/src/desktop-owner-key.mjs");
      assertCurrent(s);requireThat(here()===true,"desktop_changed");
      const proof={owner:s.owner,pid:s.pid,startedAt:s.startedAt};const key=readDesktopOwnerKey(dir,proof);
      requireThat(here()===true,"desktop_changed");const r=await localRpc(old,desktopPaths[op],data,key);
      requireThat(readDesktopOwnerKey(dir,proof)===key,"desktop_changed");
      assertCurrent(s);requireThat(here()===true,"desktop_changed");return checkDesktopReply(op,data,r);
    },
    async signOut(s,origin,ticket){assertCurrent(s);await localRpc(s,'/relay/pocket-logout',{ticket});assertCurrent(s);},
    async enroll(state,origin,account,password){
      const s=assertCurrent(state); const rec=saved();chooseOrigin(origin,rec?.origin);
      if(rec) return await summary(s,origin);
      await localRpc(s,'/relay/login',{account,password});
      return await summary(assertCurrent(state),origin);
    }
  };
}
/** Inject a host-only runtime for deterministic tests. No dependencies execute on construction. */
export function createHostSupervisor(runtime) {
  return async function getHost(input={}) {
    try{
      const {origin,cwd}=input, operation=input.operation??(input.start===false?'status':'login');
      requireThat(operation==='status'||operation==='login'||operation==='logout'||operation==='desktop','invalid_input');
      requireThat(runtime.compatible(),'unsupported');
      const initial=runtime.state(), first=runtime.saved(), requested=origin==null?undefined:httpsOrigin(origin);
      const pinned=chooseOrigin(requested,first?.origin,initial?.origin);
      if(operation==="desktop"){
        requireThat(initial&&first&&pinned,"not_running");const still=()=>{const active=runtime.state(),rec=runtime.saved();return sameInstance(initial,active)&&!!rec&&rec.origin===first.origin&&rec.deviceId===first.deviceId;};
        const verify=async()=>{requireThat(still(),"desktop_changed");const v=await runtime.summary(initial,pinned);requireThat(still()&&v?.paired===true&&v?.nativeReady===true&&v?.online===true&&v?.ownedDesktopTransfer===1,"desktop_unsupported");};
        await verify();let pending=false;
        return Object.freeze({async desktop(op,p,here){
          try{requireThat(!pending,"busy");requireThat(typeof here==="function"&&here()===true,"desktop_changed");const data=checkDesktopRequest(op,p);
            pending=true;try{await verify();requireThat(here()&&still(),"desktop_changed");const v=await runtime.desktop(initial,op,data,()=>here()&&still());requireThat(here()&&still(),"desktop_changed");return checkDesktopReply(op,data,v);}finally{pending=false;}
          }catch(e){throw redacted(e,"desktop_uncertain");}
        }});
      }
      if(operation==="logout"){
        requireThat(origin==null,"invalid_input");
        if(!initial){
          if(first||runtime.offlineLogoutPending?.())throw trouble("logout_stopped");
          return Object.freeze({logoutStatus:async()=>({state:"none"}),logout:async()=>{throw trouble("read_only")}});
        }
        requireThat(pinned,"logout_unavailable");
        const view=()=>runtime.logoutView(initial,pinned);
        const permission=await view();let pending=false;
        return Object.freeze({origin:pinned,logoutStatus:async()=>({state:permission.state}),
          async logout(){
            try{
              requireThat(!pending,"busy");pending=true;
              try{return await runtime.lock(async()=>{
                requireThat(sameInstance(initial,runtime.state()),"host_changed");
                const v=await view();requireThat(v.ticket===permission.ticket&&v.state===permission.state,"logout_changed");
                if(["none","out"].includes(v.state))return {state:v.state};
                requireThat(["account","pending"].includes(v.state),"logout_anonymous");
                try{await runtime.signOut(initial,pinned,permission.ticket);}catch{/* A timed-out POST may already have committed. Never repeat here. */}
                requireThat(sameInstance(initial,runtime.state()),"host_changed");
                const end=await view();requireThat(end.state==="out"&&!runtime.saved(),"logout_pending");
                return {state:"out"};
              });}finally{pending=false;}
            }catch(e){throw redacted(e,"logout_pending");}
          }});
      }
      requireThat(pinned,operation==='status'?'not_running':'origin_required');
      let state=initial;
      if(!state && operation==='login'){
        state=await runtime.lock(async()=>{
          const current=runtime.state(), conf=runtime.saved();chooseOrigin(pinned,conf?.origin,current?.origin);
          return current??await runtime.launch(pinned,cwd);
        });
      }
      const status=async()=>{
        try{
          if(!state){
            const now=runtime.state(),conf=runtime.saved();chooseOrigin(pinned,conf?.origin,now?.origin);
            if(now)throw trouble('host_changed');
            return Object.freeze({server:pinned,running:false,paired:!!conf,online:false,nativeReady:false});
          }
          return await runtime.summary(state,pinned);
        }catch(e){throw redacted(e);}
      };
      // Validate the actual authenticated daemon/pairing before a UI collects a password.
      if(state)await status();
      let sending=false,ambiguous=false;
      return Object.freeze({origin:pinned,status,legacyHint:runtime.legacyHint?.(),async login({account,password}={}){
        try{
          requireThat(operation==='login' && state,'read_only');requireThat(!sending,'busy');requireThat(!ambiguous,'auth_unknown');
          requireThat(validAccount(account)&&typeof password==='string' && password.length>0 && Buffer.byteLength(password)<=4096,'invalid_input');
          sending=true;
          try{return await runtime.lock(async()=>{
            const now=runtime.state(),conf=runtime.saved();chooseOrigin(pinned,conf?.origin,now?.origin);requireThat(sameInstance(now,state),'host_changed');
            const before=await status();if(before.paired)return before; // Anonymous or named pairing is never replaced.
            let after;try{after=await runtime.enroll(state,pinned,account.trim(),password);}catch(e){throw trouble(e?.code==='auth_failed'?'auth_failed':'auth_unknown');}requireThat(after?.paired && after?.server===pinned,'auth_unknown');return after;
          });}catch(e){if(!known.has(e?.code)||e.code==='auth_unknown')ambiguous=true;throw e;}
          finally{sending=false;}
        }catch(e){throw redacted(e,'auth_unknown');}
      }});
    }catch(e){throw redacted(e);}
  };
}
export const getHost = createHostSupervisor(createLocalHostRuntime());

