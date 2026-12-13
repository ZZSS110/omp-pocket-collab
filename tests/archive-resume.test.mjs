// SPDX-License-Identifier: Apache-2.0
// Local archive-resume boundary tests. No relay, host server, OMP process,
// archive worker, or filesystem path supplied by a remote request is used.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {nativeOwnedAdapter} from '../daemon/src/native-owned-routes.mjs';
import {pocketOwnedManager} from '../daemon/src/pocket-owned-manager.mjs';

const method='omp.mobile.owned.resumeArchive';
const uuid7=()=>{const value=randomUUID();return value.slice(0,14)+'7'+value.slice(15);};
const fail=code=>Object.assign(new Error(code),{code});
const hasCode=code=>error=>error?.code===code;

function fixture(t){
 const workspace=randomUUID(),session=uuid7(),generation=randomUUID(),requestId=randomUUID();
 const peer={authenticated:true},connection={peer,ownedReading:false};
 let authorized=true,connected=true,resumeEnabled=true,resumeCalls=0,resumed=null,lastSource=null,gate=null;
 const refs=new Map();
 const book=c=>{let value=refs.get(c);if(!value){value=new Map();refs.set(c,value);}return value;};
 const issue=(c,ref,revision)=>book(c).set(ref,{revision,session});
 const witness={epoch:randomUUID(),standing:randomUUID(),device:randomUUID(),ok:()=>authorized&&connected&&peer.authenticated};
 const owned={
  offered:()=>true,
  inspectLocal:()=>({workspace}),
  canResume:w=>resumeEnabled&&w.ok(),
  list:()=>({version:1,workspace,label:'local fixture',sessions:resumed?[resumed]:[]}),
  async resumeArchive(w,params,approved,source){
   assert.equal(approved(),true);
   assert.equal(source.fresh(),true);
   assert.equal(source.id,session);
   assert(Buffer.isBuffer(source.data));
   lastSource=source;
   resumeCalls++;
   resumed={version:1,workspace,session,generation,phase:'live'};
   return resumed;
  },
  disconnect(){},
  async dispose(){},
 };
 const policy={prepareWorkspace:async p=>p===peer&&p.authenticated?witness:null};
 const adapter=nativeOwnedAdapter({
  owned,
  policy,
  current:()=>connected,
  async resolveArchive(c,params,allow){
   const pending=gate;
   if(pending){gate=null;pending.enter();await pending.wait;}
   if(!allow())throw fail('native_rpc_denied');
   const record=refs.get(c)?.get(params.ref);
   if(!record||record.revision!==params.revision)throw fail('native_history_stale');
   const fresh=()=>allow()&&refs.get(c)?.get(params.ref)===record&&record.revision===params.revision;
   const source={id:record.session,file:'/fixture/archive/session.jsonl',data:Buffer.from('synthetic archive bytes'),fresh,approved:fresh};
   lastSource=source;
   return source;
  },
 });
 t.after(()=>adapter.stop());
 return {
  adapter,connection,workspace,session,requestId,issue,
  params:(extra={})=>({workspace,requestId,ref:'R'.repeat(32),revision:'S'.repeat(32),confirm:true,...extra}),
  get resumeCalls(){return resumeCalls;},
  get lastSource(){return lastSource;},
  set authorized(value){authorized=value;},
  set connected(value){connected=value;},
  set resumeEnabled(value){resumeEnabled=value;},
  set gate(value){gate=value;},
 };
}

test('resume RPC is exact, ref is connection-issued, witness is required, and v7 sessions survive',async t=>{
 const v=fixture(t),ref='A'.repeat(32),revision='B'.repeat(32);
 v.issue(v.connection,ref,revision);
 const valid=v.params({ref,revision});
 for(const bad of [
  {...valid,extra:'rejected'},
  {...valid,confirm:'yes'},
  {...valid,confirm:false},
  {...valid,ref:'short'},
  {...valid,revision:'!'.repeat(32)},
  {...valid,requestId:'not-a-uuid'},
  {...valid,workspace:'00000000-0000-7000-8000-000000000000'},
  Object.fromEntries(Object.entries(valid).filter(([key])=>key!=='revision')),
 ])
  await assert.rejects(v.adapter.call(v.connection,method,bad),hasCode('native_rpc_invalid'));
 const inherited=Object.assign(Object.create({inherited:true}),valid);
 await assert.rejects(v.adapter.call(v.connection,method,inherited),hasCode('native_rpc_invalid'));
 assert.equal(v.resumeCalls,0);

 // Well-formed random refs and revisions are still not archive capabilities.
 await assert.rejects(v.adapter.call(v.connection,method,v.params({ref:'C'.repeat(32),revision:'D'.repeat(32)})),hasCode('native_history_stale'));
 await assert.rejects(v.adapter.call(v.connection,method,v.params({ref,revision:'E'.repeat(32)})),hasCode('native_history_stale'));
 assert.equal(v.resumeCalls,0);

 v.connection.peer.authenticated=false;
 await assert.rejects(v.adapter.call(v.connection,method,valid),hasCode('native_rpc_denied'));
 v.connection.peer.authenticated=true;

 // Losing the local witness while ref resolution is pending prevents launch.
 let enter,release;
 const entered=new Promise(resolve=>enter=resolve),wait=new Promise(resolve=>release=resolve);
 v.gate={enter,wait};
 const pending=v.adapter.call(v.connection,method,v.params({requestId:randomUUID()}));
 await entered;
 v.authorized=false;
 release();
 await assert.rejects(pending,hasCode('native_rpc_denied'));
 v.authorized=true;
 assert.equal(v.resumeCalls,0);

 const result=await v.adapter.call(v.connection,method,v.params({ref,revision}));
 assert.equal(result.value.session,v.session);
 assert.equal(result.value.session[14],'7','archive UUIDv7 is valid at the native boundary');
 assert.equal(result.value.phase,'live');
 assert.equal(result.guard(),true);
 assert(v.lastSource.data.every(byte=>byte===0),'source bytes are zeroed after resume');
 v.authorized=false;
 assert.equal(result.guard(),false,'revoked witness invalidates a queued response');
 assert.equal(v.resumeCalls,1);
});

test('Pocket-owned archive opt-in is bound to the standing witness and revoke retires the grant',
 {skip:process.platform!=='linux'},
 async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-owned-revoke-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'work');fs.mkdirSync(cwd,{mode:0o700});
  const owner=randomUUID();let current=true;
  const witness={epoch:randomUUID(),standing:randomUUID(),device:randomUUID()};
  const manager=pocketOwnedManager({
   root,owner,omp:path.join(root,'never-run-omp'),current:()=>current,liveWitness:()=>witness,
  });
  const workspace=manager.grant(witness,cwd,'local archive fixture',()=>true);
  assert.equal(manager.canResume(witness),false,'archive resume starts disabled');
  assert.throws(()=>manager.enableArchiveResume(witness,workspace,false),hasCode('native_rpc_denied'));
  assert.equal(manager.enableArchiveResume(witness,workspace,true),true);
  assert.equal(manager.canResume(witness),true);
  assert.equal(manager.canResume({...witness,device:randomUUID()}),false);

  current=false;
  assert.equal(manager.canResume(witness),false,'lost local authority disables resume');
  current=true;
  assert.equal(await manager.revoke(workspace,x=>x.workspace===workspace&&x.owner===owner),true);
  assert.equal(manager.inspectLocal(),null);
  assert.equal(manager.canResume(witness),false,'revocation removes the active grant');
  assert(fs.existsSync(path.join(root,`retired-owned-${workspace}.json`)));
  assert.throws(()=>manager.enableArchiveResume(witness,workspace,true),hasCode('native_rpc_denied'));
  await assert.rejects(manager.revoke(workspace,()=>true),hasCode('native_rpc_denied'));
 },
);

import {createNativeSavedHistory,historyDisplayKey} from '../daemon/src/native-saved-history.mjs';
test('server directory distinguishes busy journals without issuing readable handles, and pages inactive projects',
 {skip:process.platform!=='linux'},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-server-index-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'work');fs.mkdirSync(dir,{mode:0o700});
  let locked;
  for(let n=0;n<27;n++){
   const id=uuid7();if(n===0)locked=id;
   const header={type:'session',version:3,cwd:n%2?'/work':'/other',id};
   const title={type:'title',v:1,pad:'',title:'Entry '+n,updatedAt:'now'};
   fs.writeFileSync(path.join(dir,'2026-12-12T12-22-22-222Z_'+id+'.jsonl'),[title,header].map(o=>JSON.stringify(o)).join('\n')+'\n',{mode:0o600});
  }
  const probe=ids=>({held:ids.filter(id=>id===locked),unknown:[]});
  const displayScope=uuid7();
  const book=createNativeSavedHistory({root,displayScope,executable:process.execPath,probe,probeNow:probe});
  const approved=()=>true,scope=cwd=>cwd==='/work'?'1:2':null;
  const first=await book.list({directory:true},approved,scope);assert(first.guard());assert.equal(first.value.archives.length,25);
  const second=await book.list({directory:true,cursor:first.value.next},approved,scope);assert(second.guard());
  const all=[...first.value.archives,...second.value.archives];assert.equal(all.length,27);
  assert.equal(all.filter(x=>x.state==='resumable').length,13);
  assert.equal(all.filter(x=>x.state==='readonly').length,13);
  const busy=all.find(x=>x.state==='busy');assert(busy);assert(!busy.title.includes('Entry'));
  await assert.rejects(book.read(busy,approved),hasCode('native_history_stale'));
  assert(!JSON.stringify(all).includes(root));
  assert.equal(busy.ref,historyDisplayKey(displayScope,locked));
  assert.notEqual(busy.ref,historyDisplayKey(uuid7(),locked));
  const other=createNativeSavedHistory({root,displayScope,executable:process.execPath,probe,probeNow:probe});
  const later=await other.list({directory:true},approved,scope);
  const r=first.value.archives.find(x=>x.state==="resumable");
  const same=later.value.archives.find(x=>x.ref===r.ref);
  assert.ok(same);assert.notEqual(r.revision,same.revision);
  await assert.rejects(other.read(r,approved),hasCode("native_history_stale"));
});
