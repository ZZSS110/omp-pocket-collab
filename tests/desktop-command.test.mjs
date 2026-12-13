// SPDX-License-Identifier: Apache-2.0
import test from "node:test";import assert from "node:assert/strict";import {randomUUID} from "node:crypto";
import {createPocketExtension} from "../omp-pocket-plugin/index.mjs";import {createHostSupervisor} from "../omp-pocket-plugin/host-supervisor.mjs";
import {checkDesktopRequest,checkDesktopReply,desktopPaths} from "../omp-pocket-plugin/desktop-contract.mjs";
import {wrapText} from "../omp-pocket-plugin/desktop-screen.mjs";
function fixture({failures={}}={}){
 const ws=randomUUID(),sid=randomUUID(),gen=randomUUID(),term=randomUUID(),w={device:randomUUID(),epoch:randomUUID(),standing:randomUUID(),fingerprint:"AAAA BBBB CCCC"};
 let match=true,hostCalls=0,seat=null,inv=null, accepted=false,rows=[{version:1,workspace:ws,session:sid,generation:gen,phase:"live"}],msgs=[{role:"assistant",text:"甲：这是专用会话。"}],logs=[],screens=[],notices=[],q=[],customs=0,cmd;
 function ok() {assert(match);}
 const scope=()=>match?{workspace:ws,label:"测试项目"}:null;
 const adapter=async(op,p,check)=>{
  assert(check());ok();logs.push({op,...p});const code=failures[op]?.shift();if(code)throw Object.assign(Error("ignored server detail"),{code});const v={version:1,workspace:p.workspace,session:p.session,generation:p.generation};
  if(op==="list")return {version:1,workspace:ws,label:"测试项目",sessions:rows};
  if(op==="create"){const n={version:1,workspace:ws,session:randomUUID(),generation:randomUUID(),phase:"live"};rows.push(n);return n;}
  assert(rows.some(x=>x.session===p.session&&x.generation===p.generation&&p.workspace===ws));
  if(op==="read")return {...v,messages:msgs,truncated:false};
  if(op==="claim"){if(seat)throw Object.assign(Error(),{code:"desktop_conflict"});seat=randomUUID();return {...v,state:"desktop",writer:seat};}
  if(op==="recovery")return {...v,recovery:!accepted&&!inv&&seat?{id:gen,expiresAt:Date.now()+30000}:null};
  if(op==="recover"){assert.equal(p.recovery,gen);assert(!accepted&&!inv);seat=randomUUID();return {...v,writer:seat,state:"desktop"};}
  if(op==="offerState"){assert.equal(p.offer,inv);return {...v,offer:inv,state:accepted?"accepted":"offered"};}
  assert.equal(p.writer,seat);
  if(op==="send"){assert(!inv);msgs=[...msgs,{role:"user",text:p.text},{role:"assistant",text:"收到。"}];return {...v,requestId:p.requestId,status:"admitted_not_completed"};}
  if(op==="offer"){inv=randomUUID();return {...v,state:"offered",offer:inv,expiresAt:Date.now()+90000};}
  if(op==="cancel"){assert.equal(p.offer,inv);inv=null;return {...v,state:"desktop"};}
  if(op==="release"){seat=null;return {...v,state:"released"};}
  throw Error("unexpected");
 };
 const ctx={mode:"tui",hasUI:true,agent:{kind:"main"},cwd:"/workspace/demo",sessionManager:{getSessionId:()=>term},ui:{notify:s=>notices.push(s),async custom(make){
  customs++; const answer=q.shift();assert(answer,"missing script action "+customs);let called=0,result;
  const panel=make({requestRender(){}},{},{},v=>{result=v;called++;});screens.push(panel.render(100).join("\n"));if(answer.pre)answer.pre();
  if(answer.fake)return {key:"yes"};if(answer.text!==undefined){panel.handleInput("\x1b[200~"+answer.text+"\x1b[201~");panel.handleInput("\r");}
  else if(answer.esc)panel.handleInput("\x1b");
  else {let steps=0;while(!panel.render(100).some(x=>x.startsWith("› ")&&x.includes(answer.pick))){assert(steps++<30,"not found: "+answer.pick+" / "+panel.render(100).join(" "));panel.handleInput("\x1b[B");}if(answer.inspect)answer.inspect(panel.render(100));panel.handleInput("\r");}
  assert.equal(called,1);return result;}}};
 createPocketExtension({host:async i=>{assert.deepEqual(i,{cwd:ctx.cwd,operation:"desktop"});hostCalls++;return {desktop:adapter};},desktopDependencies:{readWitness:()=>match?w:null,getScope:scope}})({registerCommand(n,v){assert.equal(n,"pocket");cmd=v;}});
 return {ctx,cmd,ws,sid,gen,w,logs,screens,notices,bind(...steps){q.push(...steps.map(x=>typeof x==="string"?{pick:x}:x));},invalidate(){match=false;},externalDesktop(){seat=randomUUID();},accept(){accepted=true;},hostCalls:()=>hostCalls,shown:()=>customs,done(){assert.deepEqual(q,[]);},run(){return cmd.handler("desktop",ctx);}};
}
test("registers /pocket desktop; local keyboard selects same managed session, sends once, transfers only after independently accepted receipt",async()=>{
 const x=fixture();assert(x.cmd.getArgumentCompletions("desktop").some(s=>s.value==="desktop"));
 x.bind("会话 "+x.sid.slice(0,8),"取得本机发言权","写一条消息",{text:"测试\n这是一条提交"},"发送一次","把这个会话交给手机",{pick:"向这部手机发出邀请",inspect:lines=>{const s=lines.join(" ");assert(s.includes(x.sid)&&s.includes(x.w.fingerprint)&&s.includes(x.ctx.cwd));}},"查看手机是否已接手",{pick:"查看手机是否已接手",pre:()=>x.accept()},"返回会话列表","返回普通 OMP");
 await x.run();x.done();assert.deepEqual(x.logs.map(i=>i.op),["list","read","claim","send","read","offer","offerState","offerState","list"]);
 assert(x.screens.some(s=>s.includes("手机已在同一会话接手")));assert(x.screens[0].includes("当前普通 OMP 会话不会被移动"));
 const send=x.logs.find(k=>k.op==="send");assert.equal(send.session,x.sid);assert.equal(send.text,"测试\n这是一条提交");assert(!x.screens.some(s=>s.includes(send.writer)));
});
test("open and exit is passive; canceled creation/offer and declined send never mutate",async()=>{
 const x=fixture();x.bind("新建专用会话","取消","会话 "+x.sid.slice(0,8),"取得本机发言权","把这个会话交给手机","取消","写一条消息",{text:"不发"},"取消","返回会话列表","返回普通 OMP");
 await x.run();x.done();assert.deepEqual(x.logs.map(k=>k.op),["list","read","claim","list"]);assert(x.notices.some(x=>x.includes("未移交或停止")));
 x.bind("返回会话列表","返回普通 OMP");await x.run();x.done();assert.equal(x.logs.filter(k=>k.op==="claim").length,1);
});
test("explicit creation opens the returned new ID without claiming it; no forced handoff or wake",async()=>{
 const x=fixture();x.bind("新建专用会话","确认新建","返回会话列表","返回普通 OMP");await x.run();x.done();const ops=x.logs.map(k=>k.op);assert.deepEqual(ops,["list","create","list","read","list"]);assert.notEqual(x.logs.find(k=>k.op==="read").session,x.sid);
});
test("revocation during local confirmation and forged generic return cannot produce offer or send",async()=>{
 for(const how of ["revoke","forge"]){const x=fixture();x.bind("会话 "+x.sid.slice(0,8),"取得本机发言权","把这个会话交给手机",how==="forge"?{fake:true}:{esc:true,pre:()=>x.invalidate()});
 await x.run();x.done();assert(!x.logs.some(k=>k.op==="offer"));assert(x.notices.some(x=>x.includes("关闭面板")));}
});
test("non-main, missing custom or non-TUI does not open any host or show owner data",async()=>{
 for(const f of [x=>x.ctx.mode="rpc",x=>x.ctx.agent.kind="subagent",x=>delete x.ctx.ui.custom]){const x=fixture();f(x);await x.run();assert.equal(x.hostCalls(),0);assert(!x.logs.length);}
});
test("display neutralizes controls; reject unknown routes, extra args, shell/prompts, stale replies, invalid field data",()=>{
 assert(!wrapText("hello\x1b[1;5m\u202e\u009bmark",100).join("").match(/[\x1b\u202e\u009b]/));
 const q={workspace:randomUUID(),session:randomUUID(),generation:randomUUID()};assert.throws(()=>checkDesktopRequest("toString",{}));assert.throws(()=>checkDesktopRequest("read",{...q,path:"/tmp"}));assert.throws(()=>checkDesktopRequest("send",{...q,writer:randomUUID(),requestId:randomUUID(),text:" !cmd"}));assert.throws(()=>checkDesktopReply("read",q,{version:1,...q,session:randomUUID(),messages:[],truncated:false}));assert.equal(Object.keys(desktopPaths).length,11);
});
test("supervisor pins instance, local capability and device before every scoped request; no login/launch/fallback",async()=>{
 const o="https://fixture.invalid",s={owner:randomUUID(),pid:818,start:123,startedAt:123,url:"http://127.0.0.1:12345",origin:o,token:"fake-owner-token"},r={origin:o,deviceId:randomUUID()};let state=s,cap=1,saved=r,calls=0,rot=false;const ws=randomUUID();
 const rt={compatible:()=>true,state:()=>state,saved:()=>saved,summary:async()=>({paired:true,nativeReady:true,online:true,ownedDesktopTransfer:cap}),desktop:async(_s,op,p,check)=>{assert(check());calls++;if(rot)state={...s,pid:819};return {version:1,workspace:ws,label:"示例",sessions:[]};},launch:()=>assert.fail(),enroll:()=>assert.fail()};
 const supervisor=createHostSupervisor(rt);
 cap=0;await assert.rejects(supervisor({operation:"desktop"}),{code:"desktop_unsupported"});cap=1;const h=await supervisor({operation:"desktop"});assert(!h.login);assert.deepEqual((await h.desktop("list",{},()=>true)).sessions,[]);
 await assert.rejects(h.desktop("send",{},()=>true),{code:"invalid_input"});await assert.rejects(h.desktop("list",{},()=>false));assert.equal(calls,1);
 rot=true;await assert.rejects(h.desktop("list",{},()=>true),{code:"desktop_changed"});rot=false;state=s;saved={...r,deviceId:randomUUID()};await assert.rejects(h.desktop("list",{},()=>true),{code:"desktop_changed"});assert.equal(calls,2);
});

test("local recovery only after a real claim conflict, explicit typed proof and second local confirmation; never on entry",async()=>{
 const x=fixture();x.externalDesktop();
 x.bind("会话 "+x.sid.slice(0,8),"取得本机发言权","核对此专用会话遗留的本机写席","取消","取得本机发言权","核对此专用会话遗留的本机写席","替换这个本机桌面写席","返回会话列表","返回普通 OMP");
 await x.run();x.done();assert.deepEqual(x.logs.map(x=>x.op),["list","read","claim","recovery","claim","recovery","recover","list"]);assert(x.screens.some(s=>s.includes("另一桌面窗口将立即不能发言")));
});
test("no challenge and no recovery for seat transferred to a phone",async()=>{
 const x=fixture();x.externalDesktop();x.accept();
 x.bind("会话 "+x.sid.slice(0,8),"取得本机发言权","核对此专用会话遗留的本机写席","返回会话列表","返回普通 OMP");
 await x.run();x.done();assert(!x.logs.some(k=>k.op==="recover"));assert(x.screens.some(s=>s.includes("没有可恢复的本机写席")));
});

test("worker not ready on create keeps directory read-only until a fresh list and local acknowledgement",async()=>{
 const x=fixture({failures:{create:["desktop_not_ready"]}});x.bind("新建专用会话","确认新建","刷新列表","我已核对","返回普通 OMP");await x.run();x.done();
 assert.deepEqual(x.logs.map(i=>i.op),["list","create","list"]);
 const blocked=x.screens[2];assert.match(blocked,/OMP 工作进程尚未就绪/);assert.doesNotMatch(blocked,/新建专用会话|我已核对|关闭面板/);assert.match(x.screens[3],/我已核对/);assert.match(x.screens[4],/新建专用会话/);
});
test("worker not ready on claim shows the same read-only session and never claims or offers again on refresh",async()=>{
 const x=fixture({failures:{claim:["desktop_not_ready"]}});x.bind("会话 "+x.sid.slice(0,8),"取得本机发言权","刷新已提交","我已核对","返回会话列表","返回普通 OMP");await x.run();x.done();
 assert.deepEqual(x.logs.map(i=>i.op),["list","read","claim","read","list"]);
 const s=x.screens[2];assert.match(s,/OMP 工作进程尚未就绪/);assert.match(s,/只读/);assert.match(s,/甲：这是专用会话/);assert.doesNotMatch(s,/取得本机发言权|写一条消息|我已核对/);assert(!x.notices.length);
});
test("unknown send cannot be resubmitted after navigating or only refreshing the directory; explicit read and acknowledge unlocks the same row",async()=>{
 const x=fixture({failures:{send:["desktop_uncertain"]}}),row="会话 "+x.sid.slice(0,8);
 x.bind(row,"取得本机发言权","写一条消息",{text:"不要重复发"},"发送一次","返回会话列表","刷新列表",row,"刷新已提交","我已核对","返回会话列表","返回普通 OMP");await x.run();x.done();
 assert.deepEqual(x.logs.map(i=>i.op),["list","read","claim","send","list","list","read","read","list"]);
 for(const index of [5,6,7,8])assert.doesNotMatch(x.screens[index],/我已核对|写一条消息|新建专用会话/);
 assert.match(x.screens[9],/我已核对/);assert.doesNotMatch(x.screens[9],/写一条消息/);assert.match(x.screens[10],/写一条消息/);
});
test("host revocation even with unchanged local witness closes immediately for create, claim and all reads and retains no local seat",async()=>{
 for(const op of ["create","claim","read","read-after-claim","read-after-send","offerState"]){
  const failures=op==="read-after-send"?{read:[null,"desktop_changed"]}:op==="read-after-claim"?{read:[null,"desktop_changed"]}:{[op]:["desktop_changed"]};
  const x=fixture({failures}),row="会话 "+x.sid.slice(0,8);
  x.bind(...(op==="create"?["新建专用会话","确认新建"]:[row,...(op==="read"?[]:["取得本机发言权"]),...(op==="read-after-claim"?["刷新已提交"]:op==="read-after-send"?["写一条消息",{text:"只发一次"},"发送一次"]:op==="offerState"?["把这个会话交给手机","向这部手机发出邀请","查看手机是否已接手"]:[])]));
  await x.run();x.done();assert.equal(x.shown(),x.screens.length,op+": no extra render after revocation");assert(x.notices.some(s=>s.includes("关闭面板")),op);
  // If a discarded 403 simply tries to show another panel, the script has no answer and throws.
  const before=x.screens.length;x.bind("返回普通 OMP");await x.run();x.done();assert.equal(x.screens.length,before+1,op);assert.match(x.screens.at(-1),/新建专用会话/,op);
 }
});

test("unknown receipt survives closing the panel; simply reopening the same session never unlocks or replays the write",async()=>{
 const x=fixture({failures:{send:["desktop_uncertain"]}}),row="会话 "+x.sid.slice(0,8);
 x.bind(row,"取得本机发言权","写一条消息",{text:"仅一次"},"发送一次","返回会话列表","返回普通 OMP");await x.run();x.done();const cnt=x.screens.length;
 x.bind("刷新已提交","我已核对","返回会话列表","返回普通 OMP");await x.run();x.done();
 assert.doesNotMatch(x.screens[cnt],/写一条消息|我已核对/);assert.match(x.screens[cnt+1],/我已核对/);
 assert.equal(x.logs.filter(k=>k.op==="send").length,1);assert.equal(x.logs.filter(k=>k.op==="claim").length,1);
});
