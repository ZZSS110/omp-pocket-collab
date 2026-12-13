// SPDX-License-Identifier: Apache-2.0
import {randomUUID} from 'node:crypto';

const REF_TTL=5*60*1000,MAX_REFS=64,MAX_TEXT=2000;
const uuid=s=>typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(s);
const clean=(s,max=1000)=>typeof s==="string"&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)&&s.length<=max?s.trim():null;
const out=(status,text,models=[])=>({status,text:String(text).slice(0,MAX_TEXT),models});
const modeMessages=Object.freeze({
 busy:"当前会话正忙，请稍后重试。",
 conflict:"当前模式不允许此操作，请先退出冲突模式。",
 disabled:"此功能已在主机设置中关闭。",
 invalid_request:"当前状态不适用此操作。",
});

/** Local OMP TUI actions only. `scope` is the caller's private active-phone enrollment UUID. */
export function createLiveCommands(omp){
 const refs=new Map(),busy=new Set();
 const prune=now=>{for(const [ref,row] of refs)if(row.expires<=now)refs.delete(ref);while(refs.size>MAX_REFS)refs.delete(refs.keys().next().value);};
 return async function liveCommand(ctx,{action,value,scope}={},valid){
  const models=[];
  const ok=async()=>{try{return typeof valid==="function"&&await valid()===true;}catch{return false;}};
  const blocked=(message="请求上下文已变化，未执行操作。")=>out("blocked",message);
  if(!(await ok()))return blocked();
  if(ctx?.mode!=="tui"||ctx?.hasUI!==true||ctx?.agent?.kind!=="main")return out("unsupported","此操作仅支持主机本地 OMP 交互终端。");
  const session=ctx.sessionManager?.getSessionId?.();
  if(typeof session!=="string"||!session||session.length>256||!uuid(scope))return blocked("无法核实当前会话或手机授权上下文。");
  const key=session+"\0"+scope;
  if(busy.has(key))return out("busy","当前会话已有 Pocket 操作进行中。");
  busy.add(key);
  const still=async()=>{try{return await ok()&&ctx.sessionManager?.getSessionId?.()===session;}catch{return false;}};
  const stage=async text=>{
   if(typeof ctx.ui?.getEditorText!=="function"||typeof ctx.ui?.setEditorText!=="function")return out("unsupported","当前终端不支持安全暂存命令。");
   if(!(await still()))return blocked();
   if(ctx.ui.getEditorText()!=="")return out("blocked","输入框已有内容；为保护草稿，没有替换它。请清空后重试。");
   ctx.ui.setEditorText(text);
   if(!(await still()))return blocked("授权上下文变化，已停止后续操作。");
   return out("staged","命令已放入空输入框。请检查后按回车执行，或按 Esc 取消。");
  };
  try{
   if(!(await still()))return blocked();
   if(action==="models"){
    if(typeof ctx.modelRegistry?.getAvailable!=="function")return out("unsupported","当前会话无法读取可用模型列表。");
    const available=ctx.modelRegistry.getAvailable();
    if(!(await still()))return blocked();
    if(!Array.isArray(available))return out("unsupported","当前会话无法读取可用模型列表。");
    const now=Date.now();prune(now);
    for(const model of available){
     if(typeof model?.provider!=="string"||!model.provider||typeof model?.id!=="string"||!model.id)continue;
     const name=typeof model.name==="string"&&model.name.trim()?model.name.trim():model.id;
     const label=clean(`${name} (${model.provider}/${model.id})`,180);
     if(!label)continue;
     const ref=randomUUID();refs.set(ref,{model,provider:model.provider,id:model.id,label,session,scope,expires:now+REF_TTL});
     prune(now);models.push({ref,label});
     if(models.length===MAX_REFS)break;
    }
    if(!(await still()))return blocked();
    return out("ok",models.length?"选择一个模型以切换当前会话。":"当前没有可用模型。",models);
   }
   if(action==="model"){
    if(typeof value!=="string"||!uuid(value))return out("blocked","模型选择无效，请重新获取模型列表。");
    prune(Date.now());const row=refs.get(value);
    if(!row||row.session!==session||row.scope!==scope)return out("blocked","模型选择已过期或授权上下文已变化，请重新获取模型列表。");
    if(typeof omp?.setModel!=="function"||typeof ctx.modelRegistry?.getAvailable!=="function")return out("unsupported","当前会话不支持切换模型。");
    if(!(await still()))return blocked();
    const available=ctx.modelRegistry.getAvailable();
    const current=Array.isArray(available)&&available.find(m=>m?.provider===row.provider&&m?.id===row.id);
    if(!current)return out("blocked","该模型已不可用，请重新获取模型列表。");
    const changed=await omp.setModel(current);
    if(!(await still()))return blocked("授权上下文变化，已停止后续操作。");
    return changed===true?out("ok","已切换当前会话模型。"):out("blocked","模型切换未完成，请检查当前会话状态。");
   }
   if(action==="goal.show"){
    if(typeof ctx.sessionModes?.getState!=="function")return out("unsupported","当前 OMP 版本不支持目标模式状态查询。");
    const state=ctx.sessionModes.getState()?.goal;
    if(!(await still()))return blocked();
    if(!state||state.status==="inactive")return out("ok","当前会话没有目标。");
    const objective=clean(state.objective??"",1200)??"（目标文本不可显示）";
    const status=state.status==="paused"?"已暂停":state.status==="active"?"进行中":"状态未知";
    const budget=Number.isSafeInteger(state.tokenBudget)&&state.tokenBudget>0?`预算 ${state.tokenBudget.toLocaleString()} tokens`:"未设预算";
    return out("ok",`目标${status}：${objective}\n${budget}`);
   }
   if(["goal.set","goal.pause","goal.resume","goal.drop"].includes(action)){
    if(typeof ctx.sessionModes?.set!=="function")return out("unsupported","当前 OMP 版本不支持目标模式控制。");
    let request;
    if(action==="goal.set"){
     const data=typeof value==="string"?{objective:value}:value;
     const rawObjective=data&&typeof data==="object"&&!Array.isArray(data)?data.objective:null;
     const objective=clean(rawObjective,2000);
     const tokenBudget=data&&typeof data==="object"&&!Array.isArray(data)?data.tokenBudget:undefined;
     if(!objective||typeof rawObjective!=="string"||!rawObjective.trim()||rawObjective.length>2000||
        tokenBudget!==undefined&&(!Number.isSafeInteger(tokenBudget)||tokenBudget<1||tokenBudget>1_000_000_000))
      return out("blocked","目标内容或预算格式无效，未更改会话。");
     request={mode:"goal",action:"enter",objective,...(tokenBudget===undefined?{}:{tokenBudget})};
    }else request={mode:"goal",action:action.slice("goal.".length)};
    if(!(await still()))return blocked();
    const result=await ctx.sessionModes.set(request);
    if(!(await still()))return blocked("授权上下文变化，已停止后续操作。");
    if(result?.ok===true)return out("ok",action==="goal.set"?"目标已设置。":action==="goal.pause"?"目标已暂停。":action==="goal.resume"?"目标已恢复。":"目标已结束。");
    const code=result?.code;
    return out(code==="busy"?"busy":"blocked",modeMessages[code]??"目标操作未完成，请检查当前会话状态。");
   }
   if(action==="goal.budget"){
    const budget=typeof value==="number"&&Number.isSafeInteger(value)?String(value):typeof value==="string"?value.trim():"";
    if(!(budget==="off"||/^[1-9]\d{0,8}$/u.test(budget)))return out("blocked","预算必须是正整数或 off，未更改会话。");
    if(typeof ctx.sessionModes?.getState!=="function")return out("unsupported","当前 OMP 版本不支持目标模式状态查询。");
    const state=ctx.sessionModes.getState();
    if(!(await still()))return blocked();
    if(state?.goal?.status!=="active")return out("blocked","当前没有进行中的目标，未暂存预算命令。");
    return await stage(`/goal budget ${budget}`);
   }
   if(action==="autoresearch"){
    const goal=value===undefined||value===null?"":clean(value,2000);
    if(goal===null)return out("blocked","优化目标格式无效，未暂存命令。");
    if(/^clear(?:\s|$)/iu.test(goal))return out("blocked","清理操作不能通过此入口暂存。");
    return await stage(goal?`/autoresearch ${goal}`:"/autoresearch");
   }
   return out("unsupported","不支持此 Pocket 会话操作。");
  }catch{
   if(!(await still()))return blocked("授权上下文变化，操作已停止。");
   return out("blocked","操作未完成，请检查当前 OMP 会话状态。");
  }finally{busy.delete(key);}
 };
}
