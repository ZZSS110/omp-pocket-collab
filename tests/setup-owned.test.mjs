// SPDX-License-Identifier: Apache-2.0
// Registered /pocket setup, private disposable account + selected phone records,
// real disk workspace grant. Only the supervisor and physical terminal are fixtures.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import * as consent from '../daemon/src/native-collab-consent.mjs';
import {createNativeCollabRoutes} from '../daemon/src/native-collab-routes.mjs';
import {createTunnelRouter} from '../daemon/src/relay.mjs';
import {pocketOwnedManager} from '../daemon/src/pocket-owned-manager.mjs';
import {createPocketExtension} from '../omp-pocket-plugin/index.mjs';
import {handleOwnedWorkspaceCommand} from '../omp-pocket-plugin/owned-command.mjs';

function setup(t,{fresh=false,legacy=false,view=false,archiveReady=true,setupResume=false,mobileReady=false}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-setup-only-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const cwd=path.join(root,'work'),relayDir=path.join(root,'relay'),dir=path.join(root,'consent');
 for(const p of [cwd,relayDir])fs.mkdirSync(p,{mode:0o700});
 const ids=[randomUUID(),randomUUID()],keys=ids.map(()=>randomBytes(32)),server='https://offline.invalid',account='test-local-only',identity={dir,relayDir};
 const put=(name,x)=>fs.writeFileSync(path.join(relayDir,name),JSON.stringify(x),{mode:0o600});
 const hash=b=>createHash('sha256').update(b).digest('hex');
 const creds={schemaVersion:1,authorizationMethod:'account',account,serverUrl:server,deviceId:ids[0],accessToken:'synthetic-access-only',refreshToken:'synthetic-refresh-only',accessTokenExpiresAt:Date.now()+900000,refreshTokenExpiresAt:Date.now()+960000};
 put('device.json',{schemaVersion:1,deviceId:ids[0],publicKey:keys[0].toString('base64url')});
 const pin={deviceId:ids[1],publicKey:keys[1].toString('base64url'),name:'test phone',trustedAt:Date.now(),fingerprint:hash(keys[1]).slice(0,12).toUpperCase().match(/.{4}/g).join(' '),membershipId:'account:'+hash(account).slice(0,16)};
 put('trusted-peers.json',{schemaVersion:1,peers:[pin]});put('server-credentials.json',creds);consent.enableNativeCollab(identity);
 const readConsent=()=>consent.getNativeConsentStatus(identity),read=o=>consent.getWorkspaceOwnerWitness({...identity,...o}),enroll=a=>consent.enableNativeTrustedPhone({...identity,serverUrl:server,deviceId:ids[1],access:a},readConsent());
 if(!fresh)enroll(view?'view':'control');
 const manager=pocketOwnedManager({root,owner:randomUUID(),omp:'/nonexistent/should-not-run',current:()=>true,liveWitness:read});
 const status={running:true,server,account,paired:true,online:true,nativeReady:true,autoSessionSharingSupported:true,historySupported:true,...(mobileReady?{mobileReadSupported:true}:{}),...(legacy?{}:{ownedWorkspaceSetup:true})};
 let sid=randomUUID(),cmd,grantCalls=0,customCalls=0,historyCalls=0,flip=null,feed=['\r'],customFeeds=[],forged=false,asked=0;
 const shown=[],notice=[],inputs=[],ctx={cwd,mode:'tui',hasUI:true,agent:{kind:'main'},sessionManager:{getSessionId:()=>sid},ui:{
  notify:s=>notice.push(s),async input(prompt){if(prompt.includes('输入 COMMANDS'))return '';asked++;inputs.push(prompt);if(prompt.includes('对应的编号'))return '1';if(prompt.includes('持续访问权'))return 'YES';if(prompt.includes('开放普通历史'))return setupResume?'1':'';if(prompt.includes('内置 Mobile'))return '';throw Error('unexpected generic input');},
  async custom(factory){customCalls++;if(forged)return Object.freeze({confirmed:true,label:'fake'});
   const active=customFeeds.length?customFeeds.shift():feed;
   let result;const v=factory({requestRender(){}},null,null,r=>result=r);
   for(const ch of active){shown.push(v.render(120).join('\n'));v.handleInput(ch);}
   if(flip)flip();return result;}
 }};
 const setupHistoryCommand=async()=>{historyCalls++;return consent.setNativeHistoryAccess({...identity,serverUrl:server,deviceId:ids[1],enabled:true},readConsent());};
 createPocketExtension({host:async()=>({status:async()=>({...status})}),readConsent,readOwnedWitness:read,enableAuto:(choice,s)=>{grantCalls++;return consent.enableNativeTrustedPhone({...identity,...choice},s);},inspectShortcut:async()=>({status:'already'}),setupHistoryCommand,
 ownedWorkspaceCommand:(m,c,o)=>handleOwnedWorkspaceCommand(m,c,{read,...o,archiveReady:async()=>typeof archiveReady==='function'?archiveReady():archiveReady,open:()=>manager})})({registerCommand(name,x){assert.equal(name,'pocket');cmd=x;}});
 return {ctx,cwd,status,manager,read,pin,shown,notice,inputs,identity,ids,keys,server,run:m=>cmd.handler(m,ctx),again:()=>cmd.handler('setup',ctx),type:(...s)=>feed=s,typeQueue:(...s)=>customFeeds=s.map(x=>[...x]),after:fn=>flip=fn,
    reissue:()=>enroll('control'),unpair:()=>put('trusted-peers.json',{schemaVersion:1,peers:[]}),
    changeOrigin:()=>put('server-credentials.json',{...creds,serverUrl:'https://else.invalid'}),changeAccount:()=>put('server-credentials.json',{...creds,account:'different'}),
     forge:()=>forged=true,switchRoom:()=>sid=randomUUID(),counts:()=>[customCalls,asked,grantCalls],identity,readConsent,historyCalls:()=>historyCalls,historyEnabled:()=>readConsent().historyEnabled,disk:()=>fs.readFileSync(path.join(root,'owned-workspace-v1.json'),'utf8')};
}
for(const fresh of [true,false])test('registered setup completes once for '+(fresh?'new':'previously enrolled')+' phone, existing authorization never replaced',async t=>{
 const v=setup(t,{fresh});v.type(...'实验室\rMOBILE START\r');await v.again();
 const grant=v.manager.inspectLocal();assert.equal(grant.label,'实验室');assert.deepEqual(v.manager.list(v.read()),{version:1,workspace:grant.workspace,label:'实验室',sessions:[]});
 const visible=v.shown.join('\n');for(const s of [v.cwd,v.pin.fingerprint,'模型','费用','不开放终端','Goal','手机只会看到','直接回车或 Esc 跳过'])assert(visible.includes(s),s);
 assert(!v.notice.join('').includes(v.cwd));const earlier=v.disk();v.ctx.cwd=path.dirname(v.cwd);await v.again();
 assert.equal(v.disk(),earlier);assert.deepEqual(v.counts(),[1,fresh?4:2,fresh?1:0]);
});

test('setup opt-in enables ordinary history and all-project resume after workspace review, without the snapshot prompt',async t=>{
 const v=setup(t,{setupResume:true,mobileReady:true});
 v.typeQueue('工作区\rMOBILE START\r','MOBILE RESUME ALL\r');await v.again();
 assert.equal(v.historyCalls(),1);assert.equal(v.historyEnabled(),true);assert.equal(v.manager.archiveScope(v.read()),'all');
 assert(v.inputs.some(x=>x.includes('开放普通历史')));assert(!v.inputs.some(x=>x.includes('内置 Mobile')));
});

test('setup skips the ordinary history opt-in when no matching workspace was reviewed',async t=>{
 const v=setup(t);v.type('\x1b');await v.again();
 assert.equal(v.manager.inspectLocal(),null);assert.equal(v.historyCalls(),0);assert(!v.inputs.some(x=>x.includes('开放普通历史')));
});
for(const [name,act,offers] of [
 ['read-only',v=>{},0],['legacy daemon',v=>{},0],['remote extension',v=>v.ctx.mode='rpc',0],['subagent',v=>v.ctx.agent.kind='task',0],
 ['no native overlay',v=>delete v.ctx.ui.custom,0],['directory control chars',v=>v.ctx.cwd+='\x1b[2J',0],
 ['missing stable session id',v=>v.ctx.sessionManager.getSessionId=()=>undefined,0],
 ['blank default',v=>v.type('\r'),1],['cancel',v=>v.type('q','\r','\x1b'),1],['forged success',v=>v.forge(),1],
 ['pasted confirmation',v=>v.type('q','\r','MOBILE START','\r'),1],
 ['cancel then late keys',v=>v.type('q','\r','\x1b',...'MOBILE START\r'),1],
 ['different named account',v=>v.after(v.changeAccount),1],['different origin',v=>v.after(v.changeOrigin),1],['unpaired phone',v=>v.after(v.unpair),1],
 ['new standing ID same phone',v=>v.after(v.reissue),1],['lost online',v=>v.after(()=>v.status.online=false),1],
 ['daemon no longer capable',v=>v.after(()=>delete v.status.ownedWorkspaceSetup),1],['different terminal session',v=>v.after(v.switchRoom),1],
 ['replaced directory same path',v=>v.after(()=>{fs.renameSync(v.cwd,v.cwd+'-old');fs.mkdirSync(v.cwd,{mode:0o700});}),1],
 ['different directory',v=>v.after(()=>v.ctx.cwd=path.dirname(v.cwd)),1]
])test('setup denies or skips '+name,async t=>{
 const v=setup(t,{view:name==='read-only',legacy:name==='legacy daemon'});v.type(...'test\rMOBILE START\r');act(v);await v.again();
 assert.equal(v.manager.inspectLocal(),null);assert.equal(v.counts()[0],offers);assert.equal(v.counts()[2],0);
});

test('all projects require the distinct local grant and still use the original workspace for creation',async t=>{
 const v=setup(t);v.type(...'work\rMOBILE START\r');await v.run('workspace mobile');
 v.type(...'MOBILE RESUME\r');await v.run('workspace mobile resume all');assert.equal(v.manager.archiveScope(v.read()),null);
 v.type(...'MOBILE RESUME ALL\r');await v.run('workspace mobile resume all');
 assert.equal(v.manager.archiveScope(v.read()),'all');assert(v.manager.desktopScope(v.cwd,v.read()));
 v.type(...'MOBILE OFF\r');await v.run('workspace mobile off');assert.equal(v.manager.archiveScope(v.read()),null);
});

test('ordinary archive continuation requires a separate native-key grant and ends with workspace revocation',async t=>{
 const v=setup(t);v.type(...'实验室\rMOBILE START\r');await v.run('workspace mobile');
 assert.equal(v.manager.canResume(v.read()),false);
 await v.run('workspace mobile resume status');assert(v.notice.at(-1).includes('尚未授权普通历史续接'));
 v.shown.length=0;v.type(...'MOBILE RESUME\r');await v.run('workspace mobile resume on');
 assert.equal(v.manager.canResume(v.read()),true);
 assert.equal(v.counts()[0],2);assert.equal(v.counts()[1],0);
 const visible=v.shown.join('\n');for(const s of [v.pin.fingerprint,'普通 OMP 历史文件','原会话 ID','模型上下文','追加到原文件','没有进程或占用锁','旧工具工作进程不会恢复','不会抢占桌面 OMP 写席','/pocket history on','MOBILE RESUME'])assert(visible.includes(s),s);
 assert(!visible.includes(v.cwd));assert(v.notice.at(-1).includes('撤销此授权请用 /pocket workspace mobile off'));
 v.type(...'MOBILE OFF\r');await v.run('workspace mobile off');
 assert.equal(v.manager.inspectLocal(),null);assert.equal(v.manager.canResume(v.read()),false);
});

for(const [name,feed,after,archiveReady] of [
 ['missing ordinary-history host support',['MOBILE RESUME','\r'],null,false],
 ['cancel',['\x1b'],null,true],
 ['pasted confirmation',['MOBILE RESUME','\r'],null,true],
 ['changed terminal session',[...'MOBILE RESUME\r'],v=>v.switchRoom(),true],
 ['unpaired phone',[...'MOBILE RESUME\r'],v=>v.unpair(),true],
])test('ordinary archive continuation denies '+name,async t=>{
 const v=setup(t,{archiveReady});v.type(...'local\rMOBILE START\r');await v.run('workspace mobile');
 v.type(...feed);if(after) v.after(()=>after(v));const before=v.counts()[0];await v.run('workspace mobile resume on');
 assert.equal(v.manager.canResume(v.read()),false);assert.equal(v.counts()[0],archiveReady?before+1:before);
});

test('ordinary archive continuation requires a stable local terminal session',async t=>{
 const v=setup(t);v.type(...'local\rMOBILE START\r');await v.run('workspace mobile');
 v.ctx.sessionManager.getSessionId=()=>undefined;const before=v.counts()[0];
 await v.run('workspace mobile resume on');
 assert.equal(v.manager.canResume(v.read()),false);assert.equal(v.counts()[0],before);
});

// Genuine pairing, registered consent, on-disk grant, named-account verification,
// native room registry, dispatcher, connection invalidation and final queue guards.
// The package-private session handle is inert here; this is NOT a stock worker run.
test('one elected phone: reconnect retires old writer, no implicit claim or replay, handoff unavailable',async t=>{
 const v=setup(t);v.type(...'local\rMOBILE START\r');await v.again();
 const ws=v.manager.inspectLocal().workspace,q={workspace:ws,session:randomUUID(),generation:randomUUID()};
 const otherId=randomUUID(),ids=[...v.ids,otherId],keys=[...v.keys,randomBytes(32)],otherPub=keys[2].toString('base64url');
 const otherPin={...v.pin,deviceId:otherId,publicKey:otherPub,fingerprint:createHash('sha256').update(keys[2]).digest('hex').slice(0,12).toUpperCase().match(/.{4}/g).join(' ')};
 fs.writeFileSync(path.join(v.identity.relayDir,'trusted-peers.json'),JSON.stringify({schemaVersion:1,peers:[v.pin,otherPin]}));
 const opt=consent.loadNativeCollabOwnerOptions({...v.identity,serverUrl:v.server,activeDeviceIds:()=>ids.slice(1),
   channelBinding:p=>({deviceId:p.peerDeviceId,identityKey:keys[ids.indexOf(p.peerDeviceId)].toString('base64url'),membershipId:v.pin.membershipId}),
   refreshAccount:async()=>true,accountFetch:async href=>{const u=new URL(href);assert.equal(u.origin,v.server);
     if(u.pathname.endsWith('/device-memberships'))return Response.json({error:{code:'METHOD_NOT_FOUND',retryable:false}},{status:404});
     const id=u.pathname==='/api/v1/me'?ids[0]:ids.find(x=>u.pathname==='/api/v1/devices/'+x);assert(id);
     return Response.json({deviceId:id,identityKey:keys[ids.indexOf(id)].toString('base64url'),role:id===ids[0]?'host':'client',membershipId:v.pin.membershipId});}});
 let claims=0,effects=0,releases=0,seat=null;
 const ops={...v.manager,list:w=>({...v.manager.list(w),sessions:[{version:1,...q,phase:'live'}]}),
   async claim(w,body,ch,replace){assert.equal(replace,false);assert(!seat);assert(ch.current());claims++;return seat={channel:ch};},
   async read(){return {messages:[{role:'assistant',text:'local fixture'}],truncated:false};},
   async send(w,p,ch,t){assert(ch.current()&&seat===t);effects++;return {requestId:p.requestId,status:'admitted_not_completed'};},
   disconnect(ch){if(seat?.channel===ch){seat=null;releases++;}}};
 const svc=createNativeCollabRoutes({policy:opt.policy,owned:ops,relayOrigin:opt.relayOrigin,runList:async()=>JSON.stringify({version:1,hosts:[]})});t.after(()=>svc.stop());
 const con=(peerDeviceId=ids[1])=>createTunnelRouter({port:1,token:'offline'},Object.assign(async()=>true,{supportsRoomGuard:true}),{peer:{peerDeviceId,connectionId:randomUUID()},pocketOwned:true,nativeCollab:svc,current:()=>true});
 const rpc=(c,m,p={})=>c.handle({type:'rpc.request',id:randomUUID(),payload:{method:m,params:p}}),call=(c,m,p)=>rpc(c,'omp.mobile.owned.'+m,p);
 const guard=Symbol.for('omp.pocket.native.rpc.guard'),good=r=>{assert.equal(r.type,'rpc.response',JSON.stringify(r.payload));assert(r[guard]());return r.payload.result;},
    deny=async(p,code)=>{const r=await p;assert.equal(r.type,'rpc.error',JSON.stringify(r.payload));if(code)assert.equal(r.payload.code,code);},
    speak=c=>call(c,'send',{...q,requestId:randomUUID(),text:'only explicitly sent'}),attempt=c=>call(c,'handoff',{...q,confirm:'replace-owned-writer'});
 const a=con();const firstDirectory=await rpc(a,'omp.collab.list');assert(!good(firstDirectory).capabilities.includes('pocket-owned-handoff-v1'));
 await deny(attempt(a),'CAPABILITY_NOT_SUPPORTED');const old=await call(a,'claim',q);good(old);const sent=await speak(a);good(sent);assert.equal(effects,1);
 const sibling=con(otherId);await deny(call(sibling,'claim',q),'PERMISSION_DENIED');assert(old[guard]());assert.equal(releases,0);
 const b=con();assert.equal(releases,1);assert.equal(seat,null);assert(!old[guard]());assert(!sent[guard]());assert(!firstDirectory[guard]());
 await deny(speak(a));await deny(speak(b),'PERMISSION_DENIED');
 const directory=await rpc(b,'omp.collab.list');assert(!good(directory).capabilities.includes('pocket-owned-handoff-v1'));good(await call(b,'list'));good(await call(b,'read',q));
 await deny(attempt(b),'CAPABILITY_NOT_SUPPORTED');await deny(call(b,'handoff',{...q,confirm:'not-confirmed'}),'INVALID_MESSAGE');
 assert.equal(claims,1);assert.equal(effects,1);assert.equal(seat,null);await deny(call(b,'claim',{...q,generation:randomUUID()}),'SESSION_NOT_READY');
 const reacquired=await call(b,'claim',q);good(reacquired);assert.equal(claims,2);assert.equal(effects,1);good(await speak(b));assert.equal(effects,2);
 v.changeAccount();assert(!reacquired[guard]());assert(!directory[guard]());await deny(speak(b),'PERMISSION_DENIED');assert.equal(effects,2);
});

test('live commands have a separate grant revoked by any new enrollment',async t=>{
 const v=setup(t),s=v.readConsent(),opts={...v.identity,deviceId:s.trustedPhone.deviceId,enabled:true};
 assert.equal(consent.localCommandScope(v.identity),null);
 consent.setNativeCommandAccess(opts,s);
 assert.ok(consent.localCommandScope(v.identity));
 assert.equal(v.readConsent().historyEnabled,false);
 assert.throws(()=>consent.setNativeCommandAccess(opts,s));
 consent.enableNativeTrustedPhone({...opts,access:"control",activeContext:true},v.readConsent());
 assert.equal(consent.localCommandScope(v.identity),null);
});
