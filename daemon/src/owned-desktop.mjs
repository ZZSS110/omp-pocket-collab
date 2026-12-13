// SPDX-License-Identifier: Apache-2.0
// Non-network coordinator. No desktop process lookup, journaling, shell, terminal or PID controls.
import {randomUUID} from 'node:crypto';
const fail=(code='native_rpc_denied')=>{throw Object.assign(Error(code),{code});};
const need=(x,c)=>{if(!x)fail(c);};
export const dtUuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(s);
const K=['workspace','session','generation'];const scoped=q=>({version:1,workspace:q.workspace,session:q.session,generation:q.generation});
const eq=(x,y,ks)=>x&&y&&ks.every(k=>x[k]===y[k]);const eqW=(a,b)=>eq(a,b,['epoch','standing','device','fingerprint']);
const dtoKeys={list:[],create:['workspace','requestId'],claim:K,read:K,send:[...K,'writer','requestId','text'],offer:[...K,'writer','requestId'],cancel:[...K,'writer','offer'],offerState:[...K,'writer','offer'],recovery:K,recover:[...K,'recovery','confirm'],release:[...K,'writer']};
export function createDesktopTransfer({owned,read,now=Date.now,mono=()=>performance.now()}){
 const rows=new Map(),receipts=new Map();let stopped=false,busy=false;
 const available=w=>{try{return !stopped&&typeof owned?.transferDesktop==='function'&&typeof owned?.holdsWriter==='function'&&eqW(w,read())&&owned.offered(w)===true;}catch{return false;}};
 const fresh=(e,w,q)=>!!e&&eqW(w,e.w)&&eq(e.q,q,K)&&available(w)&&owned.inspectLocal()?.workspace===q.workspace;
 const exact=(x,ks)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
 const sameToken=(e,w,q)=>fresh(e,w,q)&&owned.holdsWriter(w,q,e.ch,e.token)===true;
 const pending=e=>{const o=e?.offer;if(!o||o.state!=='offered')return false;
   if(now()>=o.expiresAt||now()<o.created||mono()>=o.until){o.state='expired';return false;}return true;};
 const trim=()=>{for(const [s,e] of rows){if(!available(e.w)){owned.disconnect(e.ch);rows.delete(s);}}
   for(const [id,r] of receipts)if(mono()>=r.horizon||!available(r.w))receipts.delete(id);};
 const remember=(e,state)=>{if(!e.offer)return;e.offer.state=state;while(receipts.size>=128)receipts.delete(receipts.keys().next().value);
   receipts.set(e.offer.id,{w:e.w,q:e.q,writer:e.writer,state,horizon:mono()+120000});};
 function localAuthorized(p,op){
   need(typeof op==='string'&&Object.hasOwn(dtoKeys,op),'native_rpc_invalid');const ks=dtoKeys[op];need(exact(p,ks),'native_rpc_invalid');
   for(const k of ks){if(k==='text')need(typeof p.text==='string'&&p.text.trim()&&Buffer.byteLength(p.text)<=8192&&!/[\x00\x1b]/u.test(p.text)&&!/^[/!]/u.test(p.text.trimStart()),'native_rpc_invalid');
     else if(k==='confirm')need(p[k]==='recover-this-desktop-seat','native_rpc_invalid');
     else need(dtUuid(p[k])||(k==='session'&&typeof p[k]==='string'&&p[k][14]==='7'&&dtUuid(p[k].slice(0,14)+'4'+p[k].slice(15))),'native_rpc_invalid');}
   const w=read();need(w&&available(w));if(op!=='list')need(owned.inspectLocal()?.workspace===p.workspace);return w;
 }
 async function local(op,p){
   const w=localAuthorized(p,op),ok=()=>available(w);trim();
   if(op==='list')return owned.list(w);
   if(op==='read')return await owned.read(w,p,ok);
   if(op==='offerState'){
     const e=rows.get(p.session);if(fresh(e,w,p)&&e.writer===p.writer&&e.offer?.id===p.offer){
       pending(e);return {...scoped(p),offer:p.offer,state:e.offer.state};}
     const r=receipts.get(p.offer);need(r&&fresh(r,w,p)&&r.writer===p.writer,'native_owned_stale');return {...scoped(p),offer:p.offer,state:r.state};
   }
   need(!busy,'native_owned_busy');busy=true;
   try{if(op==='create')return await owned.create(w,p,ok);
     let e=rows.get(p.session);
     if(op==='recovery'){
       if(!sameToken(e,w,p)||pending(e))return {...scoped(p),recovery:null};
       const o=e.recovery;
       if(!o||o.writer!==e.writer||mono()>=o.until||now()>=o.expiresAt||now()<o.created){
         const created=now();e.recovery={id:randomUUID(),created,expiresAt:created+30000,until:mono()+30000,writer:e.writer};}
       return {...scoped(p),recovery:{id:e.recovery.id,expiresAt:e.recovery.expiresAt}};
     }
     if(op==='recover'){
       const o=e?.recovery;
       need(sameToken(e,w,p)&&!pending(e)&&o&&o.writer===e.writer&&o.id===p.recovery&&mono()<o.until&&now()<o.expiresAt&&now()>=o.created,'native_owned_stale');
       // Only rotate the orphaned local controller's handle. Same retained physical
       // worker and same desktop seat; no phone claim, process or model action.
       for(const [id,r] of receipts)if(r.writer===e.writer)receipts.delete(id);
       e.recovery=null;e.writer=randomUUID();e.offer=null;return {...scoped(p),writer:e.writer,state:'desktop'};
     }
     if(op==='claim'){
       need(!e,'native_owned_busy');need(rows.size<16,'native_rpc_limit');
       const actor={w,q:scoped(p),writer:randomUUID(),offer:null,spent:new Set(),token:null};
       actor.ch=Object.freeze({current:()=>rows.get(p.session)===actor&&fresh(actor,w,p)});
       rows.set(p.session,actor);
       try{actor.token=await owned.claim(w,p,actor.ch,false);need(sameToken(actor,w,p));return {...scoped(p),writer:actor.writer,state:'desktop'};}
       catch(err){if(rows.get(p.session)===actor)rows.delete(p.session);owned.disconnect(actor.ch);throw err;}
     }
     need(e&&e.writer===p.writer&&sameToken(e,w,p));const hasOffer=pending(e);
     if(op==='offer'){
       need(!hasOffer&&!e.spent.has(p.requestId),'native_owned_busy');need(e.spent.size<128,'native_rpc_limit');
       const at=now(),m=mono();if(e.offer)remember(e,e.offer.state);
       e.recovery=null;e.spent.add(p.requestId);e.offer={id:randomUUID(),created:at,expiresAt:at+90000,until:m+90000,state:'offered'};
       return {...scoped(p),offer:e.offer.id,expiresAt:e.offer.expiresAt,state:'offered'};
     }
     if(op==='cancel'){need(hasOffer&&e.offer.id===p.offer,'native_owned_stale');remember(e,'cancelled');return {...scoped(p),state:'desktop'};}
     need(!hasOffer,'native_owned_busy');
     if(op==='release'){if(e.offer)remember(e,e.offer.state);owned.disconnect(e.ch);rows.delete(p.session);return {...scoped(p),state:'released'};}
     if(op==='send'){const out=await owned.send(w,p,e.ch,e.token);need(sameToken(e,w,p));return {...scoped(p),requestId:out.requestId,status:out.status};}
     fail();
   }finally{busy=false;}
 }
 function peek(w,p){need(available(w));const e=rows.get(p.session);
   if(!sameToken(e,w,p)||!pending(e))return null;return {id:e.offer.id,expiresAt:e.offer.expiresAt};}
 async function accept(w,p,channel,admitted){
   need(!busy,'native_owned_busy');busy=true;
   try{const e=rows.get(p.session);
     const grant=()=>admitted()&&channel.current()&&rows.get(p.session)===e&&sameToken(e,w,p)&&pending(e)&&e.offer.id===p.offer;
     need(grant(),'native_owned_stale');
     // Original desktop lease stays exclusive through every asynchronous stock check.
     // The final live-worker method swaps the precise token synchronously, once.
     const t=await owned.transferDesktop(w,p,e.ch,e.token,channel,grant);
     remember(e,'accepted');rows.delete(p.session);
     if(!admitted()||!channel.current()||!owned.holdsWriter(w,p,channel,t)){owned.disconnect(channel);fail();}
     return t;
   }finally{busy=false;}
 }
 return Object.freeze({local,available,peek,accept,stop(){stopped=true;for(const e of rows.values())owned.disconnect(e.ch);rows.clear();receipts.clear();}});
}
