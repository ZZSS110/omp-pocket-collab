// SPDX-License-Identifier: Apache-2.0
// Host-owner TUI only. All authentication, pin/account binding, consent transaction
// and local launcher writes delegate to the original guarded implementations.
import { safeDevice, label, pocketGrantDescription } from "./auto-command.mjs";
const usage = "用法：/pocket setup [HTTPS 中继地址]。不要在命令里填写账号、密码或配对码。";
const retry = "可以再次输入 /pocket setup 继续。";
const devices = s => Array.isArray(s?.devices) ? s.devices.filter(safeDevice) : [];
const selected = s => s?.enabled===true && s.trustedPhone?.paired===true &&
  ["view","control"].includes(s.trustedPhone.access) && devices(s).find(d=>d.deviceId===s.trustedPhone.deviceId);
const same = (a,b) => a && b && a.deviceId===b.deviceId && a.fingerprint===b.fingerprint;
const sameEnrollment = (a,b) => a && b && ["epoch","standing","device","fingerprint"].every(k=>a[k]===b[k]);

export function createPocketSetupWizard({login,readConsent,readOwnedWitness,ownedWorkspaceCommand,setCommands,enableHistory,archiveReady,enableAuto,setMobile,saveMobile,inspectShortcut,installShortcut,launchHint}) {
  let busy=false;
  return async (line,ctx) => {
    const ui=ctx?.ui;
    if(typeof ui?.notify!=="function")return;
    const say=(m,k="info")=>ui.notify("OMP Pocket："+m,k);
    // In the stock host UI plain input is local; selector/form dialogs may be
    // mirrored. Never route password, consent, or a filesystem change to them.
    if(ctx.mode!=="tui"||ctx.hasUI!==true||ctx.agent?.kind!=="main"||typeof ui.input!=="function"){
      say("请在这台主机的 OMP 主会话终端运行，不接受手机或子代理代办设置。","warning");return;
    }
    const args=typeof line==="string" && /^setup(?:[ \t]+(\S+))?$/u.exec(line);
    if(!args||line.length>2100){say(usage,"warning");return;}
    if(busy){say("已有一次设置正在进行；未启动第二次引导。","warning");return;}
    busy=true;
    try{
      // Bind any later workspace review to the initiating local terminal and directory.
      const terminal=ctx.sessionManager, sessionId=terminal?.getSessionId?.(), cwd=ctx.cwd, custom=ui.custom;
      const here=()=>ctx.mode==="tui" && ctx.hasUI===true && ctx.agent?.kind==="main" &&
        ctx.ui===ui && typeof custom==="function" && ui.custom===custom && ctx.cwd===cwd &&
        ctx.sessionManager===terminal && typeof sessionId==="string" && sessionId.length>0 && terminal.getSessionId()===sessionId;
      const ticket=await login("login"+(args[1]?" "+args[1]:""),ctx,true);
      if(!ticket)return; // login displayed explicit cancel, failure, or anonymous pairing state
      const ready=async()=>{
        for(;;){
          const status=await ticket.check();
          if(status==="ready")return true;
          if(status!=="connecting"){say("账号已登录，但主机协作服务未就绪或缺少设置能力。未更改权限。请用 /pocket status 检查。","warning");return false;}
          const refresh=await ui.input("账号已登录，主机正在连接中继。稍等后输入 1 再检查；Esc 退出并保留登录。","1");
          if(refresh!=="1"){say("已保留登录，未在本次引导更改手机权限。"+retry);return false;}
        }
      };
      if(!(await ready()))return;
      say("1/3 已登录 "+ticket.origin+"。手机使用同一中继和账号。");
      let s=readConsent();
      if(s?.enabled!==true){say("主机协作服务尚未准备好。请用 /pocket status 检查。","warning");return;}
      if(!s.trustedPhone && !devices(s).length){
        for(;;){
          const refresh=await ui.input("2/3 请在手机的电脑列表选择并连接这台主机。连接后在此输入 1 重新检查；Esc 可稍后继续。","1");
          if(refresh!=="1"){say("已保留登录，未在本次引导授权手机。"+retry);return;}
          if(!(await ready()))return;
          s=readConsent();
          if(s?.enabled!==true){say("协作状态已变化，请重新检查。","warning");return;}
          if(s.trustedPhone || devices(s).length)break;
        }
      }
      let phone=selected(s);
      if(s.trustedPhone){
        if(!phone){say("已有授权的账号或手机指纹无法匹配。未替换手机；请在手机上核对指纹，再用 /pocket auto status 检查。","warning");return;}
        say("2/3 保留原手机："+label(phone)+"（"+(s.trustedPhone.access==="view"?"只读":"可发言")+"）。未扩大文字、归档或设备访问范围。");
      }else{
        const ds=devices(s), options=ds.map((d,i)=>String(i+1)+". "+label(d)).join("\n");
        const choice=await ui.input("2/3 在手机设置核对设备指纹，输入对应的编号（Esc 取消）：\n"+options,"设备编号");
        const n=typeof choice==="string"&&/^[1-9][0-9]{0,3}$/u.test(choice)?Number(choice):0;
        phone=ds[n-1];
        if(!phone){say("已保留登录，未授权手机。"+retry);return;}
        const consent=await ui.input("确认给以下手机持续访问权？\n"+pocketGrantDescription(phone)+"\n允许请输入 YES，Esc 取消。","YES");
        if(consent!=="YES"){say("已保留登录，未授权手机。"+retry);return;}
        if(!(await ready()))return;
        // 's' is the ORIGINAL display snapshot with the native private picker proof,
        // not a fresh read that could make a stale confirmation valid.
        await enableAuto({deviceId:phone.deviceId,access:"control",activeContext:true,serverUrl:ticket.origin},s);
        say("2/3 已保存选定手机的本机授权。可在主机输入 /pocket auto off 撤销。");
      }
      // Capture the exact enrollment before another asynchronous wizard step. A new
      // standing grant for the very same fingerprint is still a different permission.
      const readWitness=()=>readOwnedWitness?.({serverUrl:ticket.origin});
      const elected=here() && typeof ownedWorkspaceCommand==="function" && phone && readWitness();
      const stillElected=()=>!!elected&&here()&&sameEnrollment(elected,readWitness());
      const stillAuthorized=async()=>{
        if(await ticket.check()!=="ready" || !same(phone,selected(readConsent()))){
          say("连接或授权已变化，已停止设置。请用 /pocket auto status 查看当前权限。","warning");return false;
        }
        return true;
      };
      if(!(await stillAuthorized()))return;
      if(elected && here() && typeof setCommands==="function" && elected.device===phone.deviceId && elected.fingerprint===phone.fingerprint){
        const shown=readConsent();
        if(shown.commandsEnabled===false && shown.activeContextEnabled===true && shown.trustedPhone?.access==="control"){
          const allow=await ui.input("允许这部手机管理在线会话的 Goal、切换模型、准备自动研究命令？可能产生模型费用。手机指纹 "+phone.fingerprint+"。输入 COMMANDS 允许，回车跳过。");
          if(allow==="COMMANDS"){
            if(!(await stillAuthorized())||!stillElected())return;
            await setCommands({deviceId:phone.deviceId,enabled:true,serverUrl:ticket.origin},shown);
          }
        }
      }
      let workspaceReview=null;
      if(elected && elected.device===phone.deviceId && elected.fingerprint===phone.fingerprint &&
         here() && await ticket.ownedReady?.()===true){
        workspaceReview=await ownedWorkspaceCommand("workspace mobile",ctx,{read:readWitness,ready:ticket.ownedReady,archiveReady,
          setup:{elected,here}});
        if(!(await stillAuthorized()))return;
      }
      const workspaceAvailable=workspaceReview===true||workspaceReview?.workspaceAvailable===true;
      const resumeAlready=workspaceReview?.resumeEnabled===true&&readConsent()?.historyEnabled===true;
      let choseHistoryResume=resumeAlready;
      if(workspaceAvailable&&!resumeAlready&&typeof enableHistory==="function"&&here()&&stillElected()&&await ticket.ownedReady?.()===true){
        const archiveStatus=typeof archiveReady==="function"?await archiveReady(ctx):true;
        if(archiveStatus===true&&await stillAuthorized()&&stillElected()){
          const choice=await ui.input("可选：开放普通历史并允许从所有符合条件的项目目录继续已释放的会话？继续时可能加载项目配置；新建会话仍限专用工作区。历史读取和续接范围会分别确认。输入 1 开启，回车或 Esc 跳过。");
          if(choice==="1"){
            choseHistoryResume=true;
            if(!(await stillAuthorized()))return;
            if(!stillElected()){say("手机授权变化，已停止设置。请用 /pocket auto status 核对当前权限。","warning");return;}
            await enableHistory(ctx);
            if(!(await stillAuthorized()))return;
            if(!stillElected()){say("手机授权变化，已停止设置。请用 /pocket auto status 核对当前权限。","warning");return;}
            if(readConsent()?.historyEnabled===true){
              const resumed=await ownedWorkspaceCommand("workspace mobile resume all",ctx,{read:readWitness,ready:ticket.ownedReady,archiveReady,setup:{elected,here}});
              if(!(await stillAuthorized()))return;
              if(resumed?.resumeEnabled!==true)say("历史读取如已开启会继续保留；全部项目的原历史续接尚未授权。可用 /pocket workspace mobile resume status 检查。","warning");
            }else say("未开启普通历史读取；未授权普通历史续接。可稍后运行 /pocket history on 和 /pocket workspace mobile resume all。","warning");
          }
        }
      }
      if(!choseHistoryResume&&typeof setMobile==="function" && await ticket.mobileReady?.()===true){
        const shown=readConsent();
        if(!same(phone,selected(shown))){say("手机身份有变，未设置内置 Mobile。","warning");return;}
        if(shown.mobileEnabled===true){
          say("已保留这部手机的内置 Mobile 只读模式。用 /pocket mobile off 可以关闭。");
        }else{
          const pick=await ui.input("可选：为同一部手机开启内置 Mobile 吗？手机指纹："+phone.fingerprint+"。它只能查看你在电脑上明确保存给这部手机的文字快照；不会恢复已关闭的进程、接管桌面、读取原版 Mobile 配置或开启全部 OMP 历史。开启请输入 MOBILE，Esc 跳过。","可留空跳过");
          if(pick==="MOBILE"){
            if(!(await stillAuthorized()))return;
            await setMobile({deviceId:phone.deviceId,enabled:true,serverUrl:ticket.origin},shown);
            say("已为这部手机开启桌面快照，只读，不用另装 Mobile 插件。用 /pocket mobile off 关闭。");
            if(typeof saveMobile==="function")await saveMobile(ctx);
          }
        }
      }
      const fallback=()=>say("保留当前授权。要启动新的协作会话，在工作目录的普通终端复制运行：\n"+launchHint()+"\n当前未共享的旧会话不会被接管。");
      const finish=()=>say("3/3 本机设置完成。在工作目录的普通终端运行 ~/.local/bin/omp-pocket；手机通过同账号与设备身份验证后，从首页加入。无需修改 PATH；旧会话不会被接管。");
      let status;
      try{status=(await inspectShortcut()).status;}catch{say("未能安全检查快捷方式，不会覆盖任何文件。","warning");fallback();return;}
      if(status==="already"){if(await stillAuthorized())finish();return;}
      if(status==="occupied"){say("~/.local/bin/omp-pocket 已被占用，未改动原文件。","warning");fallback();return;}
      if(status!=="absent"){say("快捷方式状态未知，未改动文件。","warning");fallback();return;}
      const answer=await ui.input("3/3 要创建可选快捷方式 ~/.local/bin/omp-pocket 吗？不修改 PATH，不覆盖文件。输入 1 创建，Esc 跳过。","1");
      if(!(await stillAuthorized()))return;
      if(answer!=="1"){fallback();return;}
      try{status=(await installShortcut()).status;}catch{say("未能安全创建快捷方式。","warning");fallback();return;}
      if(status==="installed"||status==="already")finish();
      else {say("快捷方式未创建；已有文件未改动。","warning");fallback();}
    }catch(err){
      if(err?.code==="native_consent_account"){say("这部手机的配对无法证明和主机是同一个中继账号，未授权。请在手机确认中继和账号后重新连接。","warning");return;}
      if(err?.code==="native_consent_changed"){say("选择后账号、指纹或授权状态已变化，本次授权未生效。请核对设备身份后重试。","warning");return;}
      // Never echo errors carrying untrusted API strings, usernames or credentials.
      say("设置未完成。已完成的步骤不会自动撤销或重复；用 /pocket status、/pocket auto status 核对后再继续。","warning");
    }finally{busy=false;}
  };
}
