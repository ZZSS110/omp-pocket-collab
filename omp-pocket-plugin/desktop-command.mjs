// SPDX-License-Identifier: Apache-2.0
// The terminal acts as a local client to the existing managed worker. No terminal mirroring, shell or generic command RPC.
import {randomUUID} from "node:crypto";
import {getWorkspaceOwnerWitness} from "../daemon/src/native-collab-consent.mjs";
import {verifyPocketRuntimeRoot,readPocketOwnerId} from "../daemon/src/pocket-layout.mjs";
import {pocketOwnedManager} from "../daemon/src/pocket-owned-manager.mjs";
import {desktopSession,desktopId,desktopLabel,desktopText,checkDesktopReply} from "./desktop-contract.mjs";
import {desktopScreen} from "./desktop-screen.mjs";
function verifiedScope(cwd,w){
 const root=verifyPocketRuntimeRoot(),owner=readPocketOwnerId();if(!root||!owner||!process.versions.bun)return null;
 const mgr=pocketOwnedManager({root,owner,omp:process.execPath,current:()=>verifyPocketRuntimeRoot()===root&&readPocketOwnerId()===owner,liveWitness:getWorkspaceOwnerWitness});
 return mgr.desktopScope(cwd,w);
}
const status={live:"在线",sleeping:"休眠",opening:"唤醒中",reserved:"创建中",uncertain:"待核对"};
const fp=s=>typeof s==="string"&&/^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/u.test(s);
const equal=(x,y)=>!!x&&!!y&&["epoch","standing","device","fingerprint"].every(k=>x[k]===y[k]);
const Q=r=>({workspace:r.workspace,session:r.session,generation:r.generation});
const match=(r,q)=>!!r&&!!q&&["workspace","session","generation"].every(k=>r[k]===q[k]);
const guarded=()=>{throw Object.assign(new Error("desktop_changed"),{code:"desktop_changed"});};
const brief=s=>s.slice(0,8);
export function createDesktopCommand({host,readWitness=getWorkspaceOwnerWitness,getScope=verifiedScope}){
 const busy=new WeakSet();let last=null;
 return async function desktop(line,ctx){
  const interactive=()=>ctx?.agent?.kind==="main"&&ctx?.mode==="tui"&&ctx.hasUI===true&&typeof ctx.ui?.custom==="function"&&typeof ctx.ui?.notify==="function";
  if(!interactive())return;const say=(s,t="info")=>ctx.ui.notify("OMP Pocket："+s,t);
  if(line!=="desktop")return say("用 /pocket desktop 在本机打开专用会话。","warning");
  if(busy.has(ctx.ui))return say("此终端已打开专用会话面板。","warning");busy.add(ctx.ui);
  try{
   const cwd=ctx.cwd,sid=ctx.sessionManager?.getSessionId?.(),w=readWitness();
   if(typeof sid!=="string"||!sid||typeof cwd!=="string"||!cwd.startsWith("/")||cwd.length>2048||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(cwd)||!fp(w?.fingerprint))return say("先在本机运行 /pocket setup，选定控制手机并开放一个专用工作区。","warning");
   const dir=getScope(cwd,w);if(!desktopId(dir?.workspace)||!desktopLabel(dir.label))return say("请在已授权的工作区打开 OMP 后运行 /pocket desktop；未改变任何会话。","warning");
   let revoked=false;
   const here=()=>{try{if(revoked||!interactive()||ctx.cwd!==cwd||ctx.sessionManager?.getSessionId?.()!==sid||!equal(w,readWitness()))return false;
    const d=getScope(cwd,w);return d?.workspace===dir.workspace&&d.label===dir.label;}catch{return false;}};
   if(!here())guarded();
   const api=await host({cwd,operation:"desktop"});if(!here()||typeof api?.desktop!=="function")guarded();
   const call=async(op,p)=>{if(!here())guarded();try{const r=await api.desktop(op,p,here);if(!here())guarded();return checkDesktopReply(op,p,r);}
    catch(e){if(["desktop_changed","desktop_unsupported","host_changed"].includes(e?.code))revoked=true;if(!here())guarded();throw e;}};
   if(!last||last.sid!==sid||!equal(last.w,w)||last.ws!==dir.workspace||last.cwd!==cwd)last={sid,w,ws:dir.workspace,cwd,seat:null,unknown:null};
   const memo=last;
   const pause=(q,e)=>{memo.unknown={q,notReady:e?.code==="desktop_not_ready"};memo.checked=false;};
   const checkHint=()=>!memo.unknown?"":(memo.unknown.notReady?"主机报告 OMP 工作进程尚未就绪。":"上一步的结果未确认。")+
    (memo.unknown.q?"当前只读，不会重试。请打开会话 "+brief(memo.unknown.q.session)+" 刷新并核对；若该会话已不在原状态，请刷新列表核对。":"当前只读，不会再次新建。请刷新列表核对是否已出现此会话。");
   const ack=()=>{memo.unknown=null;memo.checked=false;};
   const menu=(conf)=>desktopScreen(ctx,here,conf);
   const confirm=async(heading,desc,action)=>{const r=await menu({heading,description:desc,options:[["back","取消"],["yes",action]]});if(r.key==="stale")guarded();return r.key==="yes";};
   const directory=async()=>{const d=await call("list",{});if(d.workspace!==dir.workspace||d.label!==dir.label)guarded();return d;};
   let d=await directory(),chosen=memo.seat?.q?.session,notice="";
   for(;;){
    if(!here())guarded();let row=d.sessions.find(x=>x.session===chosen);
    if(!row){chosen=null;const options=d.sessions.map(x=>[x.session,`会话 ${brief(x.session)} · ${status[x.phase]}`]);
     if(!memo.unknown)options.push(["new","新建专用会话"]);
     options.push(["refresh","刷新列表"]);if(memo.unknown&&memo.checked)options.push(["checked","我已核对结果"]);options.push(["leave","返回普通 OMP"]);
     const pick=await menu({heading:"OMP Pocket · "+dir.label,description:["当前普通 OMP 会话不会被移动。这里打开另一条 Pocket 托管的 OMP，或选择已托管的会话。",...(notice?[notice]:[]),...(memo.unknown?[checkHint()]:[])],options});
     if(pick.key==="stale")guarded();if(["exit","leave"].includes(pick.key))break;
     if(pick.key==="refresh"){d=await directory();const q=memo.unknown?.q;memo.checked=!!memo.unknown&&(!q||!d.sessions.some(r=>match(r,q)&&r.phase==="live"));continue;}
     if(pick.key==="checked"){if(memo.checked){ack();notice="已核对；旧操作不会重发。";}continue;}
     if(pick.key==="new"){
      if(!await confirm("新建专用 OMP 会话？",["工作区："+dir.label,"目录："+cwd,"新会话使用该主机上的 OMP，不会重开桌面的现有会话。"],"确认新建"))continue;
      try{const prior=new Set(d.sessions.map(r=>r.session));const n=await call("create",{workspace:dir.workspace,requestId:randomUUID()});if(prior.has(n.session))guarded();d=await directory();row=d.sessions.find(v=>match(v,n));if(!row)guarded();chosen=row.session;notice=row.phase==="live"?"主机已确认新的在线会话。":"已登记此项，状态："+status[row.phase]+"；尚不能写入。";}catch(e){if(!here()||e?.code==="desktop_changed")guarded();pause(null,e);notice="";}continue;
     }
     if(!desktopSession(pick.key))continue;chosen=pick.key;continue;
    }
    const q=Q(row),live=row.phase==="live";if(memo.seat&&!match(memo.seat.q,q)&&memo.seat.q.session===row.session){memo.seat=null;}
    const seat=()=>match(memo.seat?.q,q)?memo.seat:null;let messages=[],truncated=false,follow=false,claimConflict=false;
    const read=async()=>{const v=await call("read",q);messages=v.messages;truncated=v.truncated;};
    const readFailed=e=>{messages=[];follow=false;if(!here()||e?.code==="desktop_changed")guarded();
     if(!memo.unknown&&e?.code==="desktop_not_ready")pause(q,e);if(memo.unknown)memo.checked=false;notice="暂时读不到此会话，请刷新，不会自动启动或领取。";};
    if(live)try{await read();}catch(e){readFailed(e);}
    for(;;){
     if(!here())guarded();const t=seat(),o=t?.offer;
     const description=["工作区："+dir.label+" · "+status[row.phase],memo.unknown?"桌面操作已暂停，当前只读。":o?"已邀请所选手机；收到手机接受回执前不算交接完成。":t?"本终端持有发言权。":"当前只读，打开页面不会领取发言权。",...(notice?[notice]:[])];
     const opts=[];if(live)opts.push(["read","刷新已提交的对话"]);
     if(live&&!memo.unknown){
      if(o){opts.push(["offerState","查看手机是否已接手"],["cancel","撤回移交邀请"]);}
      else if(t){opts.push(["send","写一条消息"],["offer","把这个会话交给手机"],["release","放下本机发言权"]);}
      else if(!memo.seat){opts.push(["claim","取得本机发言权"]);if(claimConflict)opts.push(["recovery","核对此专用会话遗留的本机写席"]);}
     }
     if(memo.unknown){description.push(checkHint());if(o)opts.push(["offerState","检查移交回执"]);if(memo.checked&&match(memo.unknown.q,q))opts.push(["checked","我已核对，不重试上一步"]);}
     opts.push(["back","返回会话列表"]);
     const a=await menu({heading:"OMP Pocket · 会话 "+brief(row.session),description,options:opts,history:()=>[...(truncated?["… 早期内容未显示"]:[]),...messages.map(m=>(m.role==="user"?"你 │ ":"OMP │ ")+m.text)],poll:live&&follow?async()=>{try{await read();}catch(e){readFailed(e);}}:null});
     if(a.key==="stale")guarded();if(["exit","back"].includes(a.key)){chosen=null;d=await directory();break;}
     if(a.key==="read"){try{await read();memo.checked=match(memo.unknown?.q,q);notice="已刷新。";}catch(e){readFailed(e);}continue;}
     if(a.key==="checked"&&memo.checked&&match(memo.unknown?.q,q)){ack();notice="已核对；不会重发上一操作。";continue;}
     if(a.key==="offerState"&&o){try{const v=await call("offerState",{...q,writer:t.writer,offer:o.id});
       if(v.state==="accepted"){memo.seat=null;follow=false;notice="手机已在同一会话接手。本终端只读。";}
       else if(["expired","cancelled"].includes(v.state)){t.offer=null;notice=v.state==="expired"?"邀请已过期，手机未取得发言权。":"邀请已撤回，未移交。";}
       else notice="还在等待手机明确接受。";if(memo.unknown&&match(memo.unknown.q,q))memo.checked=true;
      }catch(e){if(!here()||e?.code==="desktop_changed")guarded();notice="未读到可验证的移交回执，不会重新邀请。";}continue;}
     if(memo.unknown)continue;
     try{
      if(a.key==="recovery"&&claimConflict&&!t){
       claimConflict=false;const check=await call("recovery",q);if(!check.recovery){notice="没有可恢复的本机写席。若存在给手机的邀请，请在原窗口撤回或等待到期。";continue;}
       if(!await confirm("重新取得此前的本机写席？",["工作区："+dir.label,"本机目录："+cwd,"会话："+row.session,"另一桌面窗口将立即不能发言；原 OMP 进程与记录不动。不会从手机夺权，也不会接受未完成的邀请。"],"替换这个本机桌面写席"))continue;
       if(Date.now()>=check.recovery.expiresAt){notice="确认已过期，未恢复席位。";continue;}
       const r=await call("recover",{...q,recovery:check.recovery.id,confirm:"recover-this-desktop-seat"});memo.seat={q,writer:r.writer,offer:null};notice="主机已确认，这条本机写席现在属于当前窗口。";
      }else if(a.key==="claim"&&!t){const r=await call("claim",q);claimConflict=false;memo.seat={q,writer:r.writer,offer:null};notice="已取得本机发言权。";}
      else if(a.key==="send"&&t&&!o){
       const v=await menu({heading:"给此专用 OMP 写消息",description:["输入普通文字；可粘贴多行。不会执行斜杠命令。"],typing:true});if(v.key==="stale")guarded();if(v.key!=="text")continue;
       if(!desktopText(v.text)){notice="请输入不以 / 或 ! 开头的普通文字，最多 8 KiB。";continue;}
       if(!await confirm("发送到会话 "+brief(row.session)+"？",[v.text.slice(0,160), "将使用此会话模型，可能产生用量。"],"发送一次"))continue;
       const r=await call("send",{...q,writer:t.writer,requestId:randomUUID(),text:v.text});
       if(r.status!=="admitted_not_completed"){pause(q);notice="发送结果未知，不会重发。";}
       else {notice="已受理，下面显示主机已提交的回复。";follow=true;try{await read();}catch(e){readFailed(e);}}
      }else if(a.key==="offer"&&t&&!o){
       if(!await confirm("把发言权交给这部手机？",["工作区："+dir.label,"本机目录："+cwd,"会话："+row.session,"已选手机指纹："+w.fingerprint,"手机必须在到期前明确接受。等待时本机暂停发言；普通桌面 OMP 不受影响。"],"向这部手机发出邀请"))continue;
       const r=await call("offer",{...q,writer:t.writer,requestId:randomUUID()});t.offer={id:r.offer,expiresAt:r.expiresAt};notice="邀请已发出；不是已接手。到期时间："+new Date(r.expiresAt).toLocaleTimeString("zh-CN");
      }else if(a.key==="cancel"&&t&&o){const v=await call("cancel",{...q,writer:t.writer,offer:o.id});t.offer=null;notice="已撤回邀请，本机继续持有发言权。";}
      else if(a.key==="release"&&t&&!o){if(!await confirm("放下此会话的本机发言权？",["此操作不邀请任何手机，也不停止会话。"],"确认放下"))continue;await call("release",{...q,writer:t.writer});memo.seat=null;notice="已放下发言权；没有向手机发出邀请。";}
     }catch(e){
      if(!here())guarded();
      if(e?.code==="desktop_conflict"){if(a.key==="claim")claimConflict=true;notice="写席或会话正被占用。本次没有抢占。";continue;}
      if(e?.code==="desktop_changed"){memo.seat=null;memo.unknown=null;messages=[];guarded();}
      follow=false;pause(q,e);notice="";
     }
    }
   }
   if(!here())guarded();if(memo.seat&&!memo.unknown)say(memo.seat.offer?"已离开面板。原邀请仍须手机明确接受；可用 /pocket desktop 回来核对。":"已离开面板，未移交或停止会话。可用 /pocket desktop 返回本机写席。");
  }catch(e){if(e?.code==="desktop_changed")last=null;say(e?.code==="desktop_not_ready"?"主机报告 OMP 工作进程尚未就绪，无法核对会话列表；本次未重试。":e?.code==="desktop_unsupported"?"当前主机版本尚不提供桌面专用会话入口。":"未能验证当前主机、目录、设备或会话；已关闭面板。不重新发送或接管。","warning");}
  finally{busy.delete(ctx.ui);}
 };
}
