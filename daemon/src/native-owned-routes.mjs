// SPDX-License-Identifier: Apache-2.0
// Narrow, connection-bound adapter. No network listeners, shell, paths or owner actions.
const fail=(code="native_rpc_denied")=>{throw Object.assign(new Error(code),{code});};
const need=(v,c)=>{if(!v)fail(c);};
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(x);
const validId=(k,v)=>uuid(v)||(k==="session"&&typeof v==="string"&&v[14]==="7"&&uuid(v.slice(0,14)+"4"+v.slice(15)));
const exact=(o,ks)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k));
const base=["workspace","session","generation"],prefix="omp.mobile.owned.";
const keys=Object.freeze({list:[],create:["workspace","requestId"],resumeArchive:["workspace","requestId","ref","revision","confirm"],read:base,release:base,claim:base,handoff:[...base,"confirm"],desktopOffer:base,acceptDesktopOffer:[...base,"offer","requestId","confirm"],send:[...base,"requestId","text"],wake:[...base,"requestId"],sleep:base,models:base,model:[...base,"requestId","model"],goal:[...base,"requestId","objective","budget"],pauseGoal:[...base,"requestId"]});
export const ownedMethods=Object.freeze(Object.keys(keys).map(k=>prefix+k));
const phase=new Set(["reserved","opening","live","sleeping","uncertain"]);
const scoped=(p)=>({version:1,workspace:p.workspace,session:p.session,generation:p.generation});
const same=(a,b)=>base.every(k=>a[k]===b[k]);
const row=(v,ws)=>{need(exact(v,["version",...base,"phase"])&&v.version===1&&v.workspace===ws&&base.every(k=>validId(k,v[k]))&&phase.has(v.phase),"native_owned_not_ready");return {...scoped(v),phase:v.phase};};
const safeLabel=(s,n)=>typeof s==="string"&&s.length>0&&s.trim()===s&&[...s].length<=n&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
const listing=(v)=>{need(exact(v,["version","workspace","label","sessions"])&&v.version===1&&uuid(v.workspace)&&safeLabel(v.label,40)&&/^[\p{L}\p{N} _‐-]+$/u.test(v.label)&&Array.isArray(v.sessions)&&v.sessions.length<=16,"native_owned_not_ready");const sessions=v.sessions.map(x=>row(x,v.workspace));need(new Set(sessions.map(r=>r.session)).size===sessions.length,"native_owned_not_ready");return {version:1,workspace:v.workspace,label:v.label,sessions};};
function parse(m,p){
 const op=m.slice(prefix.length);need(Object.hasOwn(keys,op)&&exact(p,keys[op]),"native_rpc_invalid");
 // Goal remains entirely disabled for the restricted no-tools worker.
 if(op==="goal"||op==="pauseGoal")fail("native_rpc_disabled");
 for(const k of keys[op]){
  const s=p[k];
  if(k==="text")need(typeof s==="string"&&s.trim()!==""&&Buffer.byteLength(s)<=65536&&!/[\x00\x1b]/u.test(s)&&!/^[/!]/u.test(s.trimStart()),"native_rpc_invalid");
  else if(k==="ref"||k==="revision")need(typeof s==="string"&&/^[a-zA-Z0-9_-]{32}$/.test(s),"native_rpc_invalid");
  else if(k==="confirm"&&op==="resumeArchive")need(s===true,"native_rpc_invalid");
  else if(k==="confirm")need(s===(op==="acceptDesktopOffer"?"accept-desktop-writer":"replace-owned-writer"),"native_rpc_invalid");
  else need(validId(k,s),"native_rpc_invalid");
 }
 // The relay keeps one authenticated connection per device. Its reconnect retires
 // the old writer; never interpret "replace" as acquiring an empty seat.
 if(op==="handoff")fail("native_rpc_disabled");
 return op;
}
export function nativeOwnedAdapter({owned,desktop,policy,current,resolveArchive}){
 const channels=new Map();let stopped=false,running=false,cleaning=false;
 const available=()=>!stopped&&!!owned&&typeof policy?.prepareWorkspace==="function";
 async function witness(c){
  if(!available())return null;const w=await policy.prepareWorkspace(c.peer,owned.offered);
  return current(c)&&w?.ok()===true?w:null;
 }
 function disconnect(c){const st=channels.get(c);if(!st)return;channels.delete(c);st.tokens.clear();st.catalogs.clear();st.offers.clear();try{owned.disconnect(st.channel);}catch{}}
 function bind(c,w,ws){
  const prior=channels.get(c);
  if(prior?.workspace===ws&&prior.epoch===w.epoch&&prior.standing===w.standing&&prior.device===w.device&&prior.channel.current())return prior;
  disconnect(c);
  const channel=Object.freeze({current:()=>{try{return !stopped&&current(c)&&channels.get(c)?.channel===channel&&w.ok()&&owned.inspectLocal()?.workspace===ws;}catch{return false;}}});
  const st={workspace:ws,epoch:w.epoch,standing:w.standing,device:w.device,channel,tokens:new Map(),catalogs:new Map(),offers:new Map()};channels.set(c,st);return st;
 }
 const guarded=(value,guard)=>{need(guard());return {value,guard};};
 async function call(c,m,p){
  const op=parse(m,p);if(!available())fail("native_rpc_disabled");const w=await witness(c);need(w);
  const valid=()=>{try{return current(c)&&available()&&w.ok()===true;}catch{return false;}};
  if(op==="list"){
   const value=listing(owned.list(w));return guarded(value,()=>{try{return valid()&&JSON.stringify(listing(owned.list(w)))===JSON.stringify(value);}catch{return false;}});
  }
  need(valid()&&owned.inspectLocal()?.workspace===p.workspace);
  const st=bind(c,w,p.workspace),ch=st.channel,key=p.session+":"+p.generation;
  const allow=()=>valid()&&ch.current();
  const hasPhase=(sel,ph)=>{try{return allow()&&listing(owned.list(w)).sessions.find(x=>same(x,sel))?.phase===ph;}catch{return false;}};
  const live=()=>hasPhase(p,"live");
  if(op==="desktopOffer"){
    need(desktop?.available(w),"native_rpc_disabled");need(live(),"native_owned_not_ready");
    const o=desktop.peek(w,p),out={...scoped(p),offer:o};st.offers.delete(key);
    if(o){need(uuid(o.id)&&Number.isSafeInteger(o.expiresAt));
      // Repeated wakes can produce new generations; never keep an unbounded per-peer book.
      for(const [k,prior] of st.offers)if(prior.expiresAt<=Date.now())st.offers.delete(k);
      if(st.offers.size>=16)st.offers.delete(st.offers.keys().next().value);st.offers.set(key,o);}
    return guarded(out,()=>{try{const now=desktop.peek(w,p);return live()&&(o?st.offers.get(key)===o&&o.id===now?.id:now===null);}catch{return false;}});
  }
  if(op==="read"){
    need(!c.ownedReading,"native_rpc_busy");c.ownedReading=true;
    try{need(live(),"native_owned_not_ready");const v=await owned.read(w,p,allow);
      need(v&&Array.isArray(v.messages)&&v.messages.length<=100&&typeof v.truncated==="boolean","native_owned_not_ready");
      let bytes=0;const messages=v.messages.map(r=>{need(exact(r,["role","text"])&&["user","assistant"].includes(r.role)&&typeof r.text==="string","native_owned_not_ready");bytes+=Buffer.byteLength(r.text);return {role:r.role,text:r.text};});need(bytes<=65536,"native_owned_not_ready");
      return guarded({...scoped(p),messages,truncated:v.truncated},live);
    }finally{c.ownedReading=false;}
  }
  need(!running,"native_rpc_busy");running=true;
  try{
    if(op==="resumeArchive"){
      const permitted=()=>allow()&&owned.canResume?.(w)===true;
      need(permitted()&&resolveArchive,"native_rpc_disabled");
      const source=await resolveArchive(c,p,permitted);
      try{
        const v=row(await owned.resumeArchive(w,p,source.approved,source),p.workspace);
        return guarded(v,()=>source.approved()&&hasPhase(v,v.phase));
      }finally{source.data.fill(0);}
    }
    if(["create","wake","sleep"].includes(op)){
      let r;if(op==="sleep"){need(st.tokens.has(key)&&live());r=await owned.sleep(w,p,ch,st.tokens.get(key));st.tokens.delete(key);st.catalogs.delete(key);}
      else r=await owned[op](w,p,allow);
      const v=row(r,p.workspace);if(op!=="create")need(v.session===p.session,"native_owned_not_ready");
      return guarded(v,()=>hasPhase(v,v.phase));
    }
    need(live(),"native_owned_not_ready");
    if(op==="acceptDesktopOffer"){
      need(desktop?.available(w),"native_rpc_disabled");const o=st.offers.get(key);need(o&&o.id===p.offer,"native_owned_stale");
      st.offers.delete(key); // A failed/ambiguous delivery is not automatically replayable.
      const t=await desktop.accept(w,p,ch,allow);need(t?.channel===ch&&live());
      st.catalogs.delete(key);st.tokens.set(key,t);
      return guarded({...scoped(p),requestId:p.requestId,state:"claimed"},()=>live()&&st.tokens.get(key)===t&&owned.holdsWriter(w,p,ch,t));
    }
    if(op==="claim"){
      const t=await owned.claim(w,p,ch,false);need(t?.channel===ch&&live());
      if(st.tokens.get(key)!==t)st.catalogs.delete(key);
      st.tokens.set(key,t);return guarded({...scoped(p),state:"claimed"},()=>live()&&st.tokens.get(key)===t);
    }
    const t=st.tokens.get(key);need(t?.channel===ch);const holds=()=>live()&&st.tokens.get(key)===t;
    if(op==="release"){
      need(desktop?.available(w)&&typeof owned.release==="function","native_rpc_disabled");
      need(holds()&&owned.holdsWriter(w,p,ch,t));
      owned.release(w,p,ch,t);
      st.tokens.delete(key);st.catalogs.delete(key);st.offers.delete(key);
      return guarded({...scoped(p),state:"released"},()=>live()&&!st.tokens.has(key));
    }
    if(op==="send"){
      const a=await owned.send(w,p,ch,t);need(exact(a,["requestId","status"])&&a.requestId===p.requestId&&["admitted_not_completed","unknown"].includes(a.status),"native_owned_not_ready");
      return guarded({...scoped(p),requestId:a.requestId,status:a.status},holds);
    }
    need(["models","model"].includes(op)&&typeof owned.controls==="function","native_rpc_disabled");
    if(op==="model"){const last=st.catalogs.get(key);need(last?.token===t&&last.refs.has(p.model));}
    const a=await owned.controls(w,p,ch,t,op);
    if(op==="models"){
      need(holds()&&Array.isArray(a?.models)&&a.models.length<=128&&typeof a.truncated==="boolean","native_owned_not_ready");
      const refs=new Set(),models=a.models.map(r=>{need(exact(r,["ref","label"])&&uuid(r.ref)&&!refs.has(r.ref)&&safeLabel(r.label,160),"native_owned_not_ready");refs.add(r.ref);return {ref:r.ref,label:r.label};});
      const book={token:t,refs};st.catalogs.set(key,book);
      return guarded({...scoped(p),models,truncated:a.truncated},()=>holds()&&st.catalogs.get(key)===book);
    }
    need(a?.applied===true&&a.requestId===p.requestId,"native_owned_not_ready");
    return guarded({...scoped(p),requestId:p.requestId,applied:true},holds);
  }finally{running=false;}
 }
 const timer=owned?setInterval(()=>{if(stopped||cleaning||typeof owned.sweepRevoked!=="function")return;cleaning=true;Promise.resolve().then(()=>owned.sweepRevoked()).catch(()=>{}).finally(()=>{cleaning=false;});},1000):null;timer?.unref?.();
 return {witness,call,disconnect,async stop(){stopped=true;if(timer)clearInterval(timer);for(const c of [...channels.keys()])disconnect(c);desktop?.stop();if(owned)await owned.dispose();}};
}
