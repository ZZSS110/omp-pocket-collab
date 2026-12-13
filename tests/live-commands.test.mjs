// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createLiveCommands} from '../daemon/src/live-commands.mjs';

const scope=randomUUID();
function fixture({models=[],state={goal:{status:'inactive'}},editor='',setResult={ok:true},valid=()=>true,set=async()=>setResult,setModel=async()=>true}={}){
 const calls={modes:[],models:0,model:[],staged:[]};let session=randomUUID(),text=editor;
 const ctx={mode:'tui',hasUI:true,agent:{kind:'main'},sessionManager:{getSessionId:()=>session},
  sessionModes:{getState:()=>state,set:async request=>{calls.modes.push(request);return set(request);}},
  modelRegistry:{getAvailable:()=>{calls.models++;return models;}},
  ui:{getEditorText:()=>text,setEditorText:value=>{calls.staged.push(value);text=value;}}};
 const omp={setModel:async model=>{calls.model.push(model);return setModel(model);}};
 return {ctx,calls,command:createLiveCommands(omp),valid,scope,get text(){return text;},setSession(value){session=value;}};
}
const call=(f,action,value,opts={})=>f.command(f.ctx,{action,value,scope:opts.scope??f.scope},opts.valid??f.valid);

test('goal operations use the built-in session mode API and return bounded Chinese status',async()=>{
 const f=fixture();
 let r=await call(f,'goal.show');assert.equal(r.status,'ok');assert.match(r.text,/没有目标/u);
 r=await call(f,'goal.set',{objective:'完成测试',tokenBudget:1200});assert.equal(r.status,'ok');
 assert.deepEqual(f.calls.modes.at(-1),{mode:'goal',action:'enter',objective:'完成测试',tokenBudget:1200});
 for(const action of ['goal.pause','goal.resume','goal.drop']){r=await call(f,action);assert.equal(r.status,'ok');assert.equal(f.calls.modes.at(-1).action,action.slice(5));}
 assert.equal(r.models.length,0);assert(r.text.length<=2000);
});

test('goal validation, unsupported modes, busy results, and validity changes are guarded',async()=>{
 const f=fixture();let r=await call(f,'goal.set',{objective:'bad\nvalue'});assert.equal(r.status,'blocked');assert.equal(f.calls.modes.length,0);
 r=await call(f,'goal.set',{objective:'ok',tokenBudget:0});assert.equal(r.status,'blocked');assert.equal(f.calls.modes.length,0);
 r=await call(f,'goal.set','好'.repeat(2000));assert.equal(r.status,'ok');assert.equal(f.calls.modes.at(-1).objective.length,2000);
 r=await call(f,'goal.set','好'.repeat(2001));assert.equal(r.status,'blocked');
 const unsupported=fixture();delete unsupported.ctx.sessionModes.set;r=await call(unsupported,'goal.pause');assert.equal(r.status,'unsupported');
 const busy=fixture({setResult:{ok:false,code:'busy'}});r=await call(busy,'goal.pause');assert.equal(r.status,'busy');
 let valid=false;const denied=fixture({valid:()=>valid});r=await call(denied,'goal.drop');assert.equal(r.status,'blocked');assert.equal(denied.calls.modes.length,0);
 const changes=fixture({set:async()=>{valid=false;return {ok:true};},valid:()=>valid});valid=true;
 r=await call(changes,'goal.pause');assert.equal(r.status,'blocked');assert.equal(changes.calls.modes.length,1);
});

test('model references are opaque, capped, and bound to their issuing session and enrollment scope',async()=>{
 const available=Array.from({length:70},(_,i)=>({provider:`p${i}`,id:`m${i}`,name:`Model ${i}`}));
 const f=fixture({models:available});const listed=await call(f,'models');
 assert.equal(listed.status,'ok');assert.equal(listed.models.length,64);
 for(const entry of listed.models){assert.deepEqual(Object.keys(entry).sort(),['label','ref']);assert.match(entry.ref,/^[0-9a-f-]{36}$/iu);assert(entry.label.includes('(p'));}
 const ref=listed.models[0].ref;assert(!JSON.stringify(listed).includes(scope));
 const saved=f.ctx.sessionManager.getSessionId();f.setSession(randomUUID());
 let r=await call(f,'model',ref);assert.equal(r.status,'blocked');assert.equal(f.calls.model.length,0);
 f.setSession(saved);r=await call(f,'model',ref,{scope:randomUUID()});assert.equal(r.status,'blocked');assert.equal(f.calls.model.length,0);
 r=await call(f,'model',ref);assert.equal(r.status,'ok');assert.equal(f.calls.model[0],available[0]);
 r=await call(f,'model','provider/model');assert.equal(r.status,'blocked');
});

test('model references expire and unavailable models cannot be selected',async()=>{
 const realNow=Date.now;let now=1_000;Date.now=()=>now;
 try{
  const model={provider:'test',id:'model',name:'Test model'},f=fixture({models:[model]});
  const ref=(await call(f,'models')).models[0].ref;now+=10*60*1000;
  let r=await call(f,'model',ref);assert.equal(r.status,'blocked');assert.equal(f.calls.model.length,0);
  now+=1;const next=fixture({models:[model]});const fresh=(await call(next,'models')).models[0].ref;
  next.ctx.modelRegistry.getAvailable=()=>[];r=await call(next,'model',fresh);assert.equal(r.status,'blocked');assert.equal(next.calls.model.length,0);
 }finally{Date.now=realNow;}
});

test('goal budget stages only a validated command into an empty editor',async()=>{
 const f=fixture({state:{goal:{status:'active',objective:'目标',tokenBudget:1000}}});let r=await call(f,'goal.budget','2500');assert.equal(r.status,'staged');assert.equal(f.text,'/goal budget 2500');
 assert.deepEqual(f.calls.staged,['/goal budget 2500']);
 const occupied=fixture({editor:'keep this draft',state:{goal:{status:'active'}}});r=await call(occupied,'goal.budget','off');assert.equal(r.status,'blocked');assert.equal(occupied.text,'keep this draft');assert.equal(occupied.calls.staged.length,0);
 r=await call(f,'goal.budget','0');assert.equal(r.status,'blocked');assert.equal(f.calls.staged.length,1);
 const missing=fixture({state:{goal:{status:'active'}}});delete missing.ctx.ui.setEditorText;r=await call(missing,'goal.budget','off');assert.equal(r.status,'unsupported');
});

test('autoresearch stages a safe fixed command and rejects destructive forms without touching a draft',async()=>{
 const f=fixture();let r=await call(f,'autoresearch','改善启动时间');assert.equal(r.status,'staged');assert.equal(f.text,'/autoresearch 改善启动时间');
 const empty=fixture();r=await call(empty,'autoresearch','');assert.equal(r.status,'staged');assert.equal(empty.text,'/autoresearch');
 const off=fixture();r=await call(off,'autoresearch','off');assert.equal(r.status,'staged');assert.equal(off.text,'/autoresearch off');
 const long=fixture();const objective='改'.repeat(2000);r=await call(long,'autoresearch',objective);assert.equal(r.status,'staged');assert.equal(long.text,`/autoresearch ${objective}`);
 const occupied=fixture({editor:'typed message'});r=await call(occupied,'autoresearch','优化');assert.equal(r.status,'blocked');assert.equal(occupied.text,'typed message');
 for(const value of ['clear --reset-tree','clear','goal\nmore']){const other=fixture();r=await call(other,'autoresearch',value);assert.equal(r.status,'blocked');assert.equal(other.text,'');}
});

test('concurrent mutations for one session and enrollment are reported as busy',async()=>{
 let release;const pending=new Promise(resolve=>release=resolve),f=fixture({set:()=>pending});
 const first=call(f,'goal.pause');await new Promise(resolve=>setTimeout(resolve,0));
 const second=await call(f,'goal.resume');assert.equal(second.status,'busy');release({ok:true});
 assert.equal((await first).status,'ok');
});
