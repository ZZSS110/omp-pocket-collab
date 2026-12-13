// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensurePocketHost} from '../omp-pocket-plugin/auto-launch.mjs';
const deviceId='11223344-1111-4444-8888-123456789abc';
const read=()=>({enabled:true,relayOrigin:'ws://127.0.0.1:32100',trustedPhone:{deviceId,access:'control',paired:true},devices:[{deviceId,fingerprint:'1234 ABCD 4321'}]});
test('only an enrolled local launch restores a stopped paired host',async()=>{
 for (const [running,paired] of [[true,true],[false,true],[false,false]]){
  const calls=[];
  const getHost=async input=>{
   calls.push(input);
   const up=running||input.operation==='login';
   return {status:async()=>({running:up,paired,nativeReady:up})};
  };
  const check=await ensurePocketHost(getHost,read,'/tmp/work');
  if(paired)await check();else await assert.rejects(check);
  assert.deepEqual(calls,[{operation:'status'},...(!running&&paired?[{operation:'login',cwd:'/tmp/work'}]:[])]);
 }
});
test('device change during local launch prevents automatic restore',async()=>{
 const s=read(),calls=[];
 const getHost=async input=>{
  calls.push(input);
  return {status:async()=>{s.devices[0].fingerprint='4567 1234 AB89';return {running:false,paired:true};}};
 };
 await assert.rejects(()=>ensurePocketHost(getHost,()=>s,'/tmp/work'));
 assert.equal(calls.length,1);
});

import {createPocketAutoCommand} from '../omp-pocket-plugin/auto-command.mjs';
test('reselecting a current control phone preserves grants while legacy enrollment can upgrade',async()=>{
 for(const activeContextEnabled of [true,false]){
  const state={...read(),historyEnabled:true,activeContextEnabled};
  state.devices[0].name='Phone';
  let writes=0;
  const notices=[];
  const command=createPocketAutoCommand({readConsent:()=>state,enableAuto:async()=>{writes++;}});
  await command('auto on',{mode:'tui',ui:{select:async(_,options)=>options[0],confirm:async()=>true,notify:x=>notices.push(x)}});
  assert.equal(writes,activeContextEnabled?0:1);
  if(activeContextEnabled)assert.match(notices[0],/保持不变/);
 }
});

import {validLiveInput} from "../daemon/src/active-context.mjs";
test("live actions accept only typed fields and never accept destructive research options",()=>{
 for(const [a,v] of [["goal.show",""],["goal.set","整理项目"],["goal.budget","off"],["goal.budget","200"],["autoresearch",""],["autoresearch","off"]])assert.equal(validLiveInput(a,v),true);
 for(const [a,v] of [["goal.show","extra"],["goal.budget","0"],["goal.set",""],["model","name"],["autoresearch","clear --reset-tree"],["autoresearch","abc\n/other"],["shell","ls"]])assert.equal(validLiveInput(a,v),false);
});

import {parseNativeCollabListing,localRoomIdentity} from "../daemon/src/native-collab-discovery.mjs";
test("native discovery retains session identity locally without serializing it",()=>{
 const sessionId="01800000-1234-7123-8000-987654321abc";
 const r={instanceId:"test-ins-19",generation:1,pid:12345,sessionId,startedAt:100,access:"control",participants:1,relayConnected:true,inputRequired:false,busy:false};
 const result=parseNativeCollabListing(JSON.stringify({version:1,hosts:[r]}));
 assert.deepEqual(localRoomIdentity(result.hosts[0]),{pid:r.pid,sessionId});
 assert(!JSON.stringify(result).includes(sessionId));assert(!JSON.stringify(result).includes("12345"));
});
