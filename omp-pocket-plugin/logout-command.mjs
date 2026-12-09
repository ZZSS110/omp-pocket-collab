// SPDX-License-Identifier: Apache-2.0
// An ordinary TUI input is local. Do not use a confirm/form dialog which OMP
// can mirror to additional clients, and never accept a command-line yes/flag.
const messages=Object.freeze({
  logout_unsupported:'当前后台版本还不支持保留设备身份的退出。本次没有退出，也不会调用旧版的撤销设备操作。',
  logout_stopped:'后台未运行，本机仍有已保存的登录或未完成的退出。未启动中继，也未直接删除凭证。请在该主机由支持此命令的 Pocket 后台处理。',
  logout_changed:'确认期间本机或账号已变。未对新的登录状态执行退出，请重新运行 /pocket logout。',
  host_changed:'后台进程或端口已变，不能确认退出。请重新运行 /pocket status。',
  logout_pending:'未确认退出已完全完成。请先看 /pocket status，再在本机重试 /pocket logout；不会自动重试或关停 OMP。',
  logout_unavailable:'无法安全确认当前账号或退出状态，没有删除本机凭证。请检查本机配置。',
  logout_anonymous:'目前是匿名配对，不是账号登录。本命令不会删除已有配对。',
  busy:'另一个本机操作还在进行，请稍后重试。',
  existing_daemon:'这不是当前插件能验证的后台；没有向它发送退出命令。',
  origin_mismatch:'保存的中继地址与后台不一致，没有退出或删除配置。',
});
export function createPocketLogoutCommand({getHost}){
  let busy=false;
  return async (input,ctx)=>{
    if(ctx?.mode!=='tui'||ctx.hasUI===false||!ctx.ui)return;
    const say=(s,k='info')=>ctx.ui.notify('OMP Pocket：'+s,k);
    if(input!=='logout'){say('用法：/pocket logout（不接受参数）。','warning');return;}
    if(busy){say(messages.busy,'warning');return;}busy=true;
    try{
      const h=await getHost({operation:'logout',cwd:ctx.cwd}), v=await h.logoutStatus();
      if(['out','none'].includes(v.state)){say('本机没有中继账号登录，无需退出。');return;}
      if(v.state==='anonymous'){say(messages.logout_anonymous,'warning');return;}
      if(!['account','pending'].includes(v.state)||typeof h.origin!=='string'||!ctx.ui.input){
        say(messages.logout_unavailable,'warning');return;}
      const answer=await ctx.ui.input('仅退出本机的 '+h.origin+'？\n将断开手机连接，清除本机登录、手动共享和自动/历史授权。不会关闭 OMP 会话、注销中继账号或永久撤销设备。\n输入大写 LOGOUT 确认（本机隐藏输入），否则取消。',undefined,{secret:true});
      if(answer!=='LOGOUT'){say('已取消，没有发出退出请求。');return;}
      const end=await h.logout();
      if(end?.state!=='out'&&end?.state!=='none'){say(messages.logout_pending,'warning');return;}
      say('已断开中继并清除本机登录与 Pocket 手机授权。不会关闭已有 OMP 会话。下次需用 /pocket login 登录。');
    }catch(e){say(messages[e?.code]??'未能安全核实退出结果。请检查 /pocket status。','warning');}
    finally{busy=false;}
  };
}
