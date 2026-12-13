// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import {getWorkspaceOwnerWitness} from "../daemon/src/native-collab-consent.mjs";
import {verifyPocketRuntimeRoot,readPocketOwnerId} from "../daemon/src/pocket-layout.mjs";
import {pocketOwnedManager} from "../daemon/src/pocket-owned-manager.mjs";
const validLabel=s=>typeof s==="string"&&s.length>0&&s.length<=40&&s.trim()===s&&/^[\p{L}\p{N} _‐-]+$/u.test(s);
const exact=(a,b)=>a&&b&&["epoch","standing","device","fingerprint"].every(k=>a[k]===b[k]);
function localManager(){const root=verifyPocketRuntimeRoot(),owner=readPocketOwnerId();if(!root||!owner||!process.versions.bun)throw Error("unsupported");
 return pocketOwnedManager({root,owner,omp:process.execPath,current:()=>verifyPocketRuntimeRoot()===root&&readPocketOwnerId()===owner,liveWitness:getWorkspaceOwnerWitness});}
const safeLines=(lines,n)=>lines.flatMap(line=>{const out=[];let a="",units=0;for(const ch of line){const u=ch.codePointAt(0)>127?2:1;if(a&&units+u>n){out.push(a);a="";units=0;}a+=ch;units+=u;}out.push(a);return out;});
// Generic ui.input/confirm may be mirrored by stock Collab. This confirmation is
// received ONLY as individual native terminal keystrokes on an unmirrored custom component.
const dirStamp=p=>{try{if(fs.realpathSync(p)!==p)return null;const st=fs.lstatSync(p,{bigint:true});return st.isDirectory()?st.dev+":"+st.ino:null;}catch{return null;}};
async function localReview(ctx,w,old,setup=false,cwd=null,action=null){
 const mode=action??(old?"off":"start"),revoking=mode==="off",resuming=mode==="resume",resumingAll=mode==="resumeAll";
 let closed=false,completed=null,entered="",label="",step=revoking||resuming||resumingAll?1:0;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),120000);timer.unref?.();
 const phrase=revoking?"MOBILE OFF":resumingAll?"MOBILE RESUME ALL":resuming?"MOBILE RESUME":"MOBILE START";
 try {
  const returned=await ctx.ui.custom((ui,_theme,_keys,done)=>{
   const lines=()=>revoking?["OMP Pocket / 撤销专用工作区","工作区："+old.label,"会停止此授权下的 Pocket 自建进程，并撤销该工作区的历史续接许可。不会停止桌面 OMP 或 OMP Mobile。","本机输入 MOBILE OFF 并回车确认。Esc 取消。",entered]:
    resumingAll?["OMP Pocket / 扩大普通历史续接范围","已配对的控制手机："+w.fingerprint,"授权手机从默认历史库中任一符合条件的普通 OMP 历史原始工作目录继续原会话。保留原会话 ID 和模型上下文，新发言追加到原记录。","手机只能选择历史列表中的记录，不能输入或自选路径。受限 OMP 会在历史记录的原始项目目录运行，可能加载该目录中的项目配置。","手机新建会话仍只限专用工作区「"+old.label+"」；此授权仅扩大历史续接目录范围。","只允许继续已释放且没有进程或占用锁的记录；旧工具工作进程不会恢复，不会抢占活跃桌面写席。需另行开启 /pocket history on；使用模型可能产生费用。","此操作会将限定目录许可扩大到所有符合条件的历史目录。授权持续至撤销手机专用工作区或配对变化。","本机输入 MOBILE RESUME ALL 并回车确认。Esc 取消。",entered]:
    resuming?["OMP Pocket / 授权普通历史续接","已配对的控制手机："+w.fingerprint,"工作区："+old.label,"允许这台已配对的控制手机在原普通 OMP 历史文件上继续会话，保留原会话 ID 和模型上下文；新发言追加到原文件。","需要单独开启 /pocket history on；仅限默认本机历史库中已释放、没有进程或占用锁的会话。","旧工具工作进程不会恢复。仍运行或被占用的桌面会话不可继续，不会抢占桌面 OMP 写席。使用模型可能产生费用。","授权持续至撤销手机专用工作区或配对变化。","本机输入 MOBILE RESUME 并回车确认。Esc 取消。",entered]:
    step===0?["OMP Pocket / 可选：让手机新建专用会话","同一账号已配对的控制手机："+w.fingerprint,"本机目录："+cwd,"手机只会看到你取的别名，不会看到目录路径。输入别名并回车继续；"+(setup?"直接回车或 Esc 跳过。":"Esc 取消。"),entered]:
    ["OMP Pocket / 本机授权","同一账号已配对的控制手机："+w.fingerprint,"本机目录："+cwd,"手机所见别名："+label,"手机可以从此目录新建专用 OMP、选模型、发消息、休眠及唤醒其专用会话；使用模型可能产生费用。","不开放终端、项目工具或 Goal，也不接管普通桌面 OMP。","本授权持续至撤销或配对变化。","本机输入 MOBILE START 并回车确认。Esc 取消。",entered];
   return {render(width){return safeLines(lines(),Math.max(1,width));},invalidate(){},handleInput(k){
    if(closed||controller.signal.aborted)return;
    if(k==="\x1b"||k==="\x03"||k==="\x1b[27u"){closed=true;done(null);return;}
    if(k==="\x7f"||k==="\b"){entered=[...entered].slice(0,-1).join("");}
    else if(k==="\r"||k==="\n"){
      if(setup&&step===0&&entered===""){closed=true;done(null);return;}
      if(step===0&&validLabel(entered)){label=entered;entered="";step=1;}
      else if(step===1&&entered===phrase){closed=true;completed=Object.freeze({label,confirmed:true});done(completed);return;}
    }else if(typeof k==="string"&&[...k].length===1&&entered.length+k.length<=40&&/^[\p{L}\p{N} _‐-]$/u.test(k))entered+=k;
    ui.requestRender?.();
   }};
  },{overlay:true,signal:controller.signal});
  return completed&&returned===completed?completed:null;
 }finally{clearTimeout(timer);controller.abort();}
}
const busy=new WeakSet();
export async function handleOwnedWorkspaceCommand(cmd,ctx,{open=localManager,read=getWorkspaceOwnerWitness,ready=async()=>false,archiveReady=async()=>false,setup}={}){
 const interactive=()=>ctx?.mode==="tui"&&ctx.hasUI===true&&ctx.agent?.kind==="main"&&typeof ctx.ui?.custom==="function"&&typeof ctx.ui?.notify==="function";
 if(!interactive())return;
 const say=(t,level="info")=>ctx.ui.notify("OMP Pocket："+t,level);
 if(busy.has(ctx.ui))return say("已有本机确认待处理。","warning");busy.add(ctx.ui);
 try{
   const manager=open(),old=manager.inspectLocal(),cwd=ctx.cwd,session=()=>ctx.sessionManager?.getSessionId?.(),localSession=session();
   const scopeLabel=scope=>scope==="all"?"已授权所有符合条件历史的原始项目目录":scope==="workspace"?"仅授权专用工作区目录":"未授权普通历史续接";
   const setupResult=(workspaceAvailable,resumeEnabled)=>setup?Object.freeze({workspaceAvailable,resumeEnabled}):undefined;
   const resumeStatus=scope=>scope==="all"
     ?"已授权指定手机从默认历史库的所有符合条件原始项目目录继续普通 OMP 会话；手机只能选择历史记录，不能自选路径。继续时可能加载项目配置。需同时开启 /pocket history on。"
     :scope==="workspace"
       ?"已授权指定手机从专用工作区目录继续符合条件的普通 OMP 原会话。需同时开启 /pocket history on；要扩大范围请本机运行 /pocket workspace mobile resume all。"
       :"尚未授权普通历史续接。用 /pocket workspace mobile resume on 开启限定工作区范围，或用 /pocket workspace mobile resume all 开启所有符合条件历史原目录；需同时开启 /pocket history on。";
   const grantResume=async all=>{
     if(!old){say("请先用 /pocket workspace mobile 开放手机专用工作区。","warning");return setupResult(false,false);}
     if(setup&&(!setup.here()||!exact(setup.elected,read())||!manager.offered(read()))){say("工作区、手机或本机终端已变化，未授权。","warning");return setupResult(false,false);}
     const archiveState=await archiveReady(ctx);
     if(archiveState!==true){say(archiveState==="layout"?"无法验证默认历史库或会话占用锁目录，未授权。此版本不读取其他存储布局。":"默认历史库检查未通过或主机未就绪，未授权。请检查 /pocket status。","warning");return setupResult(false,false);}
     const w=read();if(!w){say("请先 /pocket auto on 选择同账号下已配对的控制手机。","warning");return setupResult(false,false);}
     const prior=manager.archiveScope(w);
     if(all&&prior==="all"){say("该工作区已授权从所有符合条件的普通 OMP 原始项目目录继续会话；当前范围保持不变。手机仍需 /pocket history on。");return setupResult(true,true);}
     if(!all&&prior==="all"){say("该工作区已授权所有符合条件的普通 OMP 原始项目目录；本次保持更宽范围，不会降级。需同时开启 /pocket history on。");return setupResult(true,true);}
     if(!all&&prior==="workspace"){say("该工作区已授权从专用工作区目录继续普通 OMP 原会话；扩大范围请本机运行 /pocket workspace mobile resume all。需同时开启 /pocket history on。");return setupResult(true,false);}
     const localUI=ctx.ui,terminal=ctx.sessionManager,custom=localUI.custom,localSession=terminal?.getSessionId?.(),workspace=old.workspace;
     if(typeof localSession!=="string"||localSession.length===0){say("无法确认本机终端会话，未授权。","warning");return setupResult(true,false);}
     const check=()=>interactive()&&ctx.ui===localUI&&localUI.custom===custom&&ctx.sessionManager===terminal&&terminal.getSessionId()===localSession&&manager.inspectLocal()?.workspace===workspace&&exact(read(),w)&&(!setup||(setup.here()&&exact(setup.elected,read())));
     if(!check()){say("工作区、手机或本机终端已变化，未授权。","warning");return setupResult(true,false);}
     if(!await localReview(ctx,w,old,false,null,all?"resumeAll":"resume")){say("已取消，未授权。");return setupResult(true,false);}
     if(await archiveReady(ctx)!==true||!check()){say("默认历史库、主机、工作区、手机或本机终端已变化，未授权。","warning");return setupResult(true,false);}
     if(all)manager.enableArchiveResume(w,workspace,true,"all");else manager.enableArchiveResume(w,workspace,true);
     const saved=manager.archiveScope(w);
     if(!check()||(all?saved!=="all":!(["workspace","all"].includes(saved))))return say("无法确认授权范围，请运行 /pocket workspace mobile resume status。","warning");
     say(all
       ?"已授权从所有符合条件的普通 OMP 历史原始项目目录继续原会话。受限 OMP 会在原目录运行并可能加载项目配置；手机只能选历史记录，不能自选路径。新建会话仍限专用工作区「"+old.label+"」。手机还需 /pocket history on；撤销请用 /pocket workspace mobile off。"
       :"已授权从专用工作区目录继续普通 OMP 原会话。手机还需获得历史读取权限：/pocket history on；撤销此授权请用 /pocket workspace mobile off。");
     return setupResult(true,true);
   };
   if(cmd==="workspace mobile status")return say(old?"已授权手机专用工作区「"+old.label+"」；普通历史续接："+scopeLabel(manager.archiveScope(read()))+"。不代表有在线进程。":"未开放手机专用工作区。");
   if(cmd==="workspace mobile resume"||cmd==="workspace mobile resume status")return say(old?resumeStatus(manager.archiveScope(read()))+" 用 /pocket workspace mobile off 撤销。":"未开放手机专用工作区，不能授权普通历史续接。");
   if(cmd==="workspace mobile resume on")return await grantResume(false);
   if(cmd==="workspace mobile resume all")return await grantResume(true);
   if(cmd==="workspace mobile off"){
     if(!old)return say("未开放手机专用工作区。");
     if(!await localReview(ctx,null,old))return say("已取消。");
     await manager.revoke(old.workspace,x=>interactive()&&session()===localSession&&x.workspace===old.workspace);
     return say("已撤销手机专用工作区和其普通历史续接许可。此授权的专用进程将停止；普通桌面 OMP 不受影响。");
   }
   if(cmd!=="workspace mobile")return say("用 /pocket workspace mobile、/pocket workspace mobile status、/pocket workspace mobile resume on|all|status 或 /pocket workspace mobile off。");
   if(setup&&(!setup.here()||!exact(setup.elected,read())))return setupResult(false,false);
   if(setup&&old){
     if(!manager.offered(read())){say("已有工作区授权与当前选定手机身份不匹配，未保留或扩大授权。","warning");return setupResult(false,false);}
     say("保留已有手机专用工作区，本次不更换目录或授权。");return setupResult(true,manager.archiveScope(read())==="all");
   }
   if(old)return say("已授权「"+old.label+"」。想更换目录，请先撤销。");
   if(!await ready(ctx))return say("主机未就绪；请先 /pocket setup，并检查 /pocket status。","warning");
   const w=read();if(!w)return say("请先 /pocket auto on 选择同账号下已配对的控制手机。","warning");
   // Do not render terminal controls, ambiguous bidirectional text or a truncated path.
   if(typeof cwd!=="string"||!cwd.startsWith("/")||cwd.length>2048||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(cwd))return say("当前目录无法安全显示，未授权。","warning");
   const stamp=dirStamp(cwd);
   const check=()=>!!stamp&&dirStamp(cwd)===stamp&&(!setup||(setup.here()&&exact(setup.elected,w)))&&interactive()&&session()===localSession&&ctx.cwd===cwd&&exact(read(),w);
   if(!check())return;
   const res=await localReview(ctx,w,null,!!setup,cwd);
   if(!res){say(setup?"已跳过手机专用工作区；其他设置继续。":"已取消。");return setupResult(false,false);}
   if(!validLabel(res.label)||!await ready(ctx)||!check())return say("主机、目录或已选手机变化，未授权。","warning");
   manager.grant(w,cwd,res.label,check);say("已向所选手机开放「"+res.label+"」。手机刷新后可进入专用会话，本次未启动任何进程。");return setupResult(true,false);
 }catch{return say("未完成授权操作。请检查 /pocket status；普通桌面会话未作更改。","warning");}
 finally{busy.delete(ctx.ui);}
}
