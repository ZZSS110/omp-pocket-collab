// SPDX-License-Identifier: Apache-2.0
import {saveOwnerBranch} from '../daemon/src/pocket-mobile-owner-save.mjs';
export async function savePocketMobileFromTui(ctx,{read,root,owner}){
 if(ctx?.mode!=="tui"||ctx.hasUI!==true||ctx.agent?.kind!=="main"||typeof ctx.ui?.input!=="function")return;
 const say=(s,k="info")=>ctx.ui.notify("OMP Pocket："+s,k);
 const src=ctx.sessionManager;let snap;
 try{const r=root(),o=owner(),w=read();if(!r||!o||!w||!src?.getEntry){say("无法核实这台主机、手机或当前会话。未保存。","warning");return;}
    const sid=src.getSessionId(),leaf=src.getLeafId();
    if(await ctx.ui.input("可选：将本次 OMP 桌面会话的当前分支文字保存到这部手机的内置 Mobile 历史？手机指纹："+w.fingerprint+"。仅含最近已提交的用户/助手文字，不含工具记录；这是快照，不是实时会话或接管。确认请输入 SAVE，Esc 跳过。","可留空跳过")!=="SAVE")return;
    const still=()=>{const now=read();return root()===r&&owner()===o&&now?.scope===w.scope&&now?.deviceId===w.deviceId&&now?.fingerprint===w.fingerprint&&ctx.sessionManager===src;};
    snap=saveOwnerBranch({root:r,owner:o,scope:w.scope,manager:src,sid,leaf,still});
 }catch{say("会话或授权已变化，或私有存储当前不可用。未发送任何手机操作。","warning");return;}
 say(snap.count?"已主动保存 "+snap.count+" 条桌面文字。手机进入本机的内置 Mobile 历史查看；桌面会话继续运行。":"还没有可保存的已提交文字。完成一轮对话后，用 /pocket mobile save 保存。");
}
