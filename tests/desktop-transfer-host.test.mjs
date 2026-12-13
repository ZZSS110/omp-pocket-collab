// SPDX-License-Identifier: Apache-2.0
// Isolated, no real relay, no AI requests. Auth/production routes+seat-swap are real;
// the retained stock child's state/lease/file and model are fixture-only in this suite.
import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createServer,request} from 'node:http';import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {pocketOwnedManager} from '../daemon/src/pocket-owned-manager.mjs';import {createDesktopTransfer} from '../daemon/src/owned-desktop.mjs';import {swapDesktopSeat} from '../daemon/src/pocket-owned-worker.mjs';import {createNativeCollabRoutes,isNativeOnlyPath} from '../daemon/src/native-collab-routes.mjs';import {createTunnelRouter} from '../daemon/src/relay.mjs';import * as auth from '../daemon/src/native-collab-consent.mjs';
import {Daemon,parseArgs} from '../daemon/src/server.mjs';import {openPocketLayout} from '../daemon/src/pocket-layout.mjs';import {readDesktopOwnerKey,issueDesktopOwnerKey} from '../daemon/src/desktop-owner-key.mjs';
const good=async value=>{const r=await value;assert.equal(r.type,'rpc.response',JSON.stringify(r.payload));assert(r[guard]());return r.payload.result;};
const guard=Symbol.for('omp.pocket.native.rpc.guard'),denied=async(value,code)=>{const r=await value;assert.equal(r.type,'rpc.error');if(code)assert.equal(r.payload.code,code);};
const hash=b=>createHash('sha256').update(b).digest('hex'),sc=q=>({workspace:q.workspace,session:q.session,generation:q.generation});
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-transfer-')),cwd=path.join(root,'only');fs.mkdirSync(cwd,{mode:0o700});
 const d={dir:path.join(root,'consent'),relayDir:path.join(root,'relay')};fs.mkdirSync(d.relayDir,{mode:0o700});t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
 const ids=Array.from({length:3},()=>randomUUID()),keys=ids.map(()=>randomBytes(32).toString('base64url')),account='owner-offline',origin='https://offline.invalid',membershipId='account:'+hash(account).slice(0,16);
 const write=(n,v)=>fs.writeFileSync(path.join(d.relayDir,n),JSON.stringify(v),{mode:0o600});
 write('device.json',{schemaVersion:1,deviceId:ids[0],publicKey:keys[0]});auth.enableNativeCollab(d);const creds={schemaVersion:1,authorizationMethod:'account',account,serverUrl:origin,deviceId:ids[0],accessToken:'synthetic-access-scope',refreshToken:'synthetic-refresh-scope',accessTokenExpiresAt:Date.now()+900000,refreshTokenExpiresAt:Date.now()+960000};
 write('server-credentials.json',creds);write('trusted-peers.json',{schemaVersion:1,peers:ids.slice(1).map((deviceId,j)=>({deviceId,name:'fixture phone',publicKey:keys[j+1],trustedAt:Date.now(),membershipId,fingerprint:hash(Buffer.from(keys[j+1],'base64url')).slice(0,12).toUpperCase().match(/.{4}/g).join(' ')}))});
 const read=()=>auth.getWorkspaceOwnerWitness({...d,serverUrl:origin}),enroll=access=>auth.enableNativeTrustedPhone({...d,serverUrl:origin,deviceId:ids[1],access},auth.getNativeConsentStatus(d));enroll('control');
 const disk=pocketOwnedManager({root,owner:randomUUID(),omp:'/not-run',current:()=>true,liveWitness:read});
 disk.grant(read(),cwd,'test',()=>true);const ws=disk.inspectLocal().workspace;assert.deepEqual(disk.desktopScope(cwd,read()),{workspace:ws,label:'test'});assert.equal(disk.desktopScope(root,read()),null);
 const q={workspace:ws,session:randomUUID(),generation:randomUUID()},msgs=[],created=new Map();let lease=null,effects=0,elapsed=0,swapHook=null,busy=false;
 const list=w=>({...disk.list(w),sessions:created.size?[{version:1,...q,phase:'live'}]:[]}),ok=(w,p)=>!!created.size&&disk.offered(w)&&Object.keys(q).every(k=>q[k]===p[k]);
 const holds=t=>t!=null&&t===lease&&t.channel.current()===true;const owned={...disk,list,
  async create(w,p,allow){assert.equal(p.workspace,ws);assert(allow());created.set(p.requestId,1);return {version:1,...q,phase:'live'};},
  async claim(w,p,ch,take){assert.equal(take,false);if(!ok(w,p)||lease)throw Object.assign(Error(),{code:'native_owned_busy'});return lease=Object.freeze({channel:ch});},
  async read(w,p,allow){assert(ok(w,p)&&allow());return {version:1,...q,messages:[...msgs],truncated:false};},
  release(w,p,ch,t){assert(ok(w,p)&&t.channel===ch&&holds(t));lease=null;},
  holdsWriter:(w,p,c,t)=>ok(w,p)&&t?.channel===c&&holds(t),
  async transferDesktop(w,p,old,t,next,allow){assert(ok(w,p)&&t.channel===old);return await swapDesktopSeat({old:t,next,allow,holds,state:async()=>{if(swapHook){const f=swapHook;swapHook=null;f();}return {isStreaming:busy,isSettled:!busy};},commit:n=>lease=n});},
  async send(w,p,ch,t){assert(ok(w,p)&&t.channel===ch&&holds(t));effects++;msgs.push({role:'user',text:p.text},{role:'assistant',text:'fixture reply'});return {requestId:p.requestId,status:'admitted_not_completed'};},
  disconnect(ch){if(lease?.channel===ch)lease=null;}
 };
 const transfer=createDesktopTransfer({owned,read,now:()=>Date.now()+elapsed,mono:()=>elapsed});
 const opt=auth.loadNativeCollabOwnerOptions({...d,serverUrl:origin,activeDeviceIds:()=>ids.slice(1),channelBinding:p=>({deviceId:p.peerDeviceId,identityKey:keys[ids.indexOf(p.peerDeviceId)],membershipId}),refreshAccount:async()=>true,accountFetch:async href=>{
 const u=new URL(href);assert.equal(u.origin,origin);if(u.pathname.endsWith('/device-memberships'))return Response.json({error:{code:'METHOD_NOT_FOUND',retryable:false}},{status:404});
 const id=u.pathname==='/api/v1/me'?ids[0]:ids.find(x=>u.pathname==='/api/v1/devices/'+x);assert(id);return Response.json({deviceId:id,identityKey:keys[ids.indexOf(id)],role:id===ids[0]?'host':'client',membershipId});}});
 const svc=createNativeCollabRoutes({policy:opt.policy,activeContext:{},owned,desktop:transfer,relayOrigin:opt.relayOrigin,runList:async()=>JSON.stringify({version:1,hosts:[]})});t.after(()=>svc.stop());
 const connect=(n=1)=>createTunnelRouter({port:1,token:'fixture'},Object.assign(async()=>true,{supportsRoomGuard:true}),{peer:{peerDeviceId:ids[n],connectionId:randomUUID()},pocketOwned:true,nativeCollab:svc,current:()=>true});
 const rpc=(c,m,p={})=>c.handle({type:'rpc.request',id:randomUUID(),payload:{method:m,params:p}}),call=(c,m,p)=>rpc(c,'omp.mobile.owned.'+m,p);
 return {commands:enabled=>auth.setNativeCommandAccess({...d,serverUrl:origin,deviceId:ids[1],enabled},auth.getNativeConsentStatus(d)),root,read,disk,transfer,local:transfer.local,connect,rpc,call,q,ws,effects:()=>effects,created:()=>created.size,advance:()=>elapsed+=91000,hook:f=>swapHook=f,
   setBusy:x=>busy=x,revoke:()=>enroll('view'),badAccount:()=>write('server-credentials.json',{...creds,account:'other'})};
}
const accept=(v,c,id,x={})=>v.call(c,'acceptDesktopOffer',{...v.q,offer:id,confirm:'accept-desktop-writer',requestId:randomUUID(),...x});
const offer=(v,writer)=>v.local('offer',{...v.q,writer,requestId:randomUUID()});
const prep=async(v,c)=>{const q=sc(await good(v.call(c,'create',{workspace:v.ws,requestId:randomUUID()})));assert.deepEqual(q,v.q);const {writer}=await v.local('claim',q);return writer;};
test('real peer policy + fixed native dispatcher with one inert worker: explicit desktop send → phone accept/send',async t=>{
 const v=fixture(t),c=v.connect(),q=v.q,writer=await prep(v,c);assert((await good(v.rpc(c,'omp.collab.list'))).capabilities.includes('pocket-owned-desktop-transfer-v1'));
 await v.local('send',{...q,writer,requestId:randomUUID(),text:'computer once'});await denied(v.call(c,'claim',q),'REQUEST_CONFLICT');
 assert.equal((await good(v.call(c,'desktopOffer',q))).offer,null);const o=await offer(v,writer);
 await assert.rejects(v.local('send',{...q,writer,requestId:randomUUID(),text:'blocked'}));await assert.rejects(v.local('release',{...q,writer}));
 await denied(v.call(c,'claim',q),'REQUEST_CONFLICT');await denied(accept(v,c,o.offer),'FULL_RESYNC_REQUIRED');
 const peek=await v.call(c,'desktopOffer',q);assert.equal((await good(peek)).offer.id,o.offer);const p=v.connect();
 await denied(accept(v,p,o.offer),'FULL_RESYNC_REQUIRED');assert(!peek[guard]());const sibling=v.connect(2);await denied(v.call(sibling,'desktopOffer',q),'PERMISSION_DENIED');
 await good(v.call(p,'desktopOffer',q));await denied(accept(v,p,o.offer,{confirm:'no'}),'INVALID_MESSAGE');await denied(accept(v,p,o.offer,{generation:randomUUID()}),'SESSION_NOT_READY');
 assert.equal((await v.local('offerState',{...q,writer,offer:o.offer})).state,'offered');
 const ack=await accept(v,p,o.offer);assert.equal((await good(ack)).state,'claimed');assert.equal((await v.local('offerState',{...q,writer,offer:o.offer})).state,'accepted');
 await denied(accept(v,p,o.offer),'FULL_RESYNC_REQUIRED');await assert.rejects(v.local('send',{...q,writer,requestId:randomUUID(),text:'stale'}));await assert.rejects(v.local('claim',q));await assert.rejects(v.local('cancel',{...q,writer,offer:o.offer}));
 await good(v.call(p,'send',{...q,requestId:randomUUID(),text:'phone once'}));assert.equal(v.effects(),2);assert.equal(v.created(),1);
 assert.deepEqual((await good(v.call(p,'read',q))).messages.map(r=>r.text),['computer once','fixture reply','phone once','fixture reply']);const again=v.connect();assert(!ack[guard]());await denied(v.call(again,'send',{...q,requestId:randomUUID(),text:'no replay'}),'PERMISSION_DENIED');
 assert.equal(v.created(),1);assert.equal(v.effects(),2);
});
for(const why of ['cancel','expire','busy','expire-at-final-check','account-at-final-check','view-at-final-check'])test('desktop offer fails closed on '+why,async t=>{
 const v=fixture(t),p=v.connect(),w=await prep(v,p),o=await offer(v,w),q=v.q;const proof=await v.call(p,'desktopOffer',q);await good(proof);
 if(why==='cancel')await v.local('cancel',{...q,writer:w,offer:o.offer});
 if(why==='expire')v.advance();if(why==='busy')v.setBusy(true);
 if(why==='expire-at-final-check')v.hook(v.advance);if(why==='account-at-final-check')v.hook(v.badAccount);if(why==='view-at-final-check')v.hook(v.revoke);
 await denied(accept(v,p,o.offer));await denied(v.call(p,'send',{...q,requestId:randomUUID(),text:'not admitted'}));assert.equal(v.effects(),0);assert.equal(v.created(),1);
 if(why!=='busy')assert(!proof[guard]());
 if(why==='cancel'||why.startsWith('expire')){assert.equal((await v.local('offerState',{...q,writer:w,offer:o.offer})).state,why==='cancel'?'cancelled':'expired');
   await denied(v.call(p,'claim',q),'REQUEST_CONFLICT');await v.local('send',{...q,writer:w,requestId:randomUUID(),text:'desktop still owns'});assert.equal(v.effects(),1);}
});
test('orphaned desktop controller: separately reviewed local recovery, same worker, never phone or pending',async t=>{
 const v=fixture(t),p=v.connect(),q=v.q,old=await prep(v,p);
 const ask=()=>v.local('recovery',q);const recover=(id,x={})=>v.local('recover',{...q,recovery:id,confirm:'recover-this-desktop-seat',...x});
 const first=(await ask()).recovery;await assert.rejects(recover(first.id,{confirm:'no'}));await assert.rejects(recover(first.id,{generation:randomUUID()}));
 const o=await offer(v,old);assert.equal((await ask()).recovery,null);await assert.rejects(recover(first.id));await v.local('cancel',{...q,writer:old,offer:o.offer});
 const second=(await ask()).recovery;assert.notEqual(first.id,second.id);v.advance();await assert.rejects(recover(second.id));
 const review=(await ask()).recovery,n=await recover(review.id);assert.notEqual(n.writer,old);
 await assert.rejects(v.local('offerState',{...q,writer:old,offer:o.offer}));await assert.rejects(recover(review.id));await assert.rejects(v.local('send',{...q,writer:old,requestId:randomUUID(),text:'stale window'}));
 await denied(v.call(p,'claim',q),'REQUEST_CONFLICT');await v.local('send',{...q,writer:n.writer,requestId:randomUUID(),text:'new local window'});
 const fresh=await offer(v,n.writer);await good(v.call(p,'desktopOffer',q));await good(accept(v,p,fresh.offer));assert.equal((await ask()).recovery,null);await assert.rejects(recover(review.id));
 assert.equal(v.created(),1);assert.equal(v.effects(),1);
});

test('private owner key and actual HTTP dual listeners (no relay or worker launched)',async t=>{
 const hostHome=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-owner-http-')),envKey=process.env.HOME,old=process.env.OMP_POCKET_PLUGIN_HOST;
 process.env.HOME=hostHome;process.env.OMP_POCKET_PLUGIN_HOST='1';
 t.after(()=>{process.env.HOME=envKey;if(old===undefined)delete process.env.OMP_POCKET_PLUGIN_HOST;else process.env.OMP_POCKET_PLUGIN_HOST=old;fs.rmSync(hostHome,{recursive:true,force:true});});
 const {root,owner}=openPocketLayout({create:true}),token='not-a-real-base-bearer-token',daemon=new Daemon({...parseArgs([]),relay:undefined,host:'127.0.0.1',port:0,registryFile:path.join(root,'sessions.json')},token);
 const ident={owner,pid:process.pid,startedAt:daemon.startedAt},key=issueDesktopOwnerKey(root,ident);
 assert.equal(readDesktopOwnerKey(root,ident),key);assert.notEqual(key,token);assert.throws(()=>readDesktopOwnerKey(root,{...ident,startedAt:ident.startedAt+1}));
 const kfile=path.join(root,'desktop-owner-v1.json');assert.equal(fs.statSync(kfile).mode&0o777,0o600);
 let calls=0;daemon.pocketDesktop={local:async op=>{assert.equal(op,'list');calls++;return {version:1,visible:true};}};daemon.desktopIncomingOK=k=>{try{return k===key&&readDesktopOwnerKey(root,ident)===key;}catch{return false;}};
 daemon.buildRelay('https://offline.invalid'); // constructs second real listener; do not start a relay connection
 const listen=s=>new Promise((a,b)=>{s.once('error',b);s.listen(0,'127.0.0.1',a);});
 await listen(daemon.server);await listen(daemon.tunnelServer);t.after(()=>Promise.all([daemon.server,daemon.tunnelServer].map(s=>new Promise(r=>s.close(r)))));
 const ports=[daemon.server.address().port,daemon.tunnelServer.address().port];let sent=0;
 const go=(port,alter={},route='/pocket/desktop/list',method='POST')=>new Promise((resolve,reject)=>{
   const b='{}',headers={'content-type':'application/json','content-length':'2','x-omp-mobile-probe':'1',authorization:'Bearer '+token,'x-omp-pocket-desktop-owner':key,...alter};
   for(const k of Object.keys(headers))if(headers[k]===undefined)delete headers[k];
   const r=request({hostname:'127.0.0.1',port,path:route,agent:false,method,headers},resp=>{
     let raw='';resp.setEncoding('utf8');resp.on('data',v=>raw+=v);resp.on('end',()=>{sent++;resolve({status:resp.statusCode,headers:resp.headers,body:JSON.parse(raw)});});});
   r.on('error',reject);r.end(b);});
 const positive=await go(ports[0]);assert.equal(positive.status,200);assert.equal(positive.headers['access-control-allow-origin'],undefined);
 for(const h of [{'x-omp-pocket-desktop-owner':undefined},{'x-omp-pocket-desktop-owner':'wrong'},{authorization:'Bearer x'},{origin:'https://offline.invalid'},{cookie:'fixture=true'},{'sec-fetch-mode':'cors'},{'x-forwarded-for':'127.0.0.1'},{'x-omp-mobile-probe':undefined},{host:'else.invalid'},{'x-omp-mobile-relay':'1'}]){
   const r=await go(ports[0],h);assert.equal(r.status,403,JSON.stringify(Object.keys(h)));assert(!JSON.stringify(r.body).includes(key));}
 assert.equal((await go(ports[1])).status,403);assert.equal((await go(ports[0],{},'/pocket/desktop/list?x=1')).status,403);assert.equal((await go(ports[0],{},'/pocket/desktop/list','OPTIONS')).status,403);
 assert.equal(calls,1);assert(sent>=14);assert(isNativeOnlyPath('/pocket/desktop/claim')&&isNativeOnlyPath('/%70ocket/desktop/claim'));
 // Explicit owner-only failure is not an account revocation. Do not reveal raw
 // stock errors/paths or classify rejection on the secondary listener.
 const localOK=daemon.desktopIncomingOK,local=daemon.pocketDesktop.local;
 let reason='native_owned_not_ready',dropped=false;
 daemon.pocketDesktop.local=async()=>{if(dropped)daemon.desktopIncomingOK=()=>false;
   throw Object.assign(Error('SYNTHETIC_PRIVATE_MARKER'),{code:reason});};
 const notReady=await go(ports[0]);assert.deepEqual([notReady.status,notReady.body],[412,{error:'session_not_ready'}]);
 assert.equal((await go(ports[1])).status,403);assert.equal((await go(ports[0],{'x-omp-pocket-desktop-owner':undefined})).status,403);
 for(const c of ['native_rpc_denied','unrecognized-internal-reason']){reason=c;const r=await go(ports[0]);assert.deepEqual([r.status,r.body],[403,{error:'unavailable'}]);}
 reason='native_owned_not_ready';dropped=true;const revoked=await go(ports[0]);assert.equal(revoked.status,403);assert(!JSON.stringify(revoked.body).includes('SYNTHETIC_PRIVATE_MARKER'));
 daemon.desktopIncomingOK=localOK;daemon.pocketDesktop.local=local;
 fs.chmodSync(kfile,0o644);assert.throws(()=>readDesktopOwnerKey(root,ident));fs.chmodSync(kfile,0o600);
 const k2=issueDesktopOwnerKey(root,{...ident,startedAt:ident.startedAt+1});assert.notEqual(k2,key);assert.throws(()=>readDesktopOwnerKey(root,ident));assert.equal((await go(ports[0])).status,403);assert.equal(calls,1);
});


test("phone releases only its claimed session and desktop reclaims same generation",async t=>{
 const v=fixture(t),c=v.connect(),q=v.q,writer=await prep(v,c);
 await v.local("release",{...q,writer});
 await good(v.call(c,"claim",q));
 await good(v.call(c,"send",{...q,requestId:randomUUID(),text:"on mobile"}));
 await assert.rejects(v.local("claim",q));
 const result=await good(v.call(c,"release",q));assert.equal(result.state,"released");
 await denied(v.call(c,"send",{...q,requestId:randomUUID(),text:"stale"}),"PERMISSION_DENIED");
 const next=await v.local("claim",q);
 await v.local("send",{...q,writer:next.writer,requestId:randomUUID(),text:"on desktop"});
 assert.equal(v.effects(),2);assert.equal(v.created(),1);
});

test("command capability is bound to phone identity and command request requires an active control stream", async t=>{
 const v=fixture(t),c=v.connect();
 const caps=async()=> (await good(v.rpc(c,"omp.collab.list"))).capabilities.includes("pocket-live-commands-v1");
 assert.equal(await caps(),false);
 v.commands(true);
 assert.equal(await caps(),true);
 const body={stream:randomUUID(),requestId:randomUUID(),action:"goal.show",value:""};
 await denied(v.rpc(c,"omp.collab.command",body),"PERMISSION_DENIED");
 await denied(v.rpc(c,"omp.collab.command",{...body,action:"raw"}),"INVALID_MESSAGE");
 v.commands(false);
 assert.equal(await caps(),false);
});
