// SPDX-License-Identifier: Apache-2.0
// Closed local owner API. Nothing here accepts a remote URL, a command line or a filesystem path.
export const desktopPaths=Object.freeze({list:"/pocket/desktop/list",recovery:"/pocket/desktop/recovery",recover:"/pocket/desktop/recover",read:"/pocket/desktop/read",create:"/pocket/desktop/create",claim:"/pocket/desktop/claim",send:"/pocket/desktop/send",offer:"/pocket/desktop/offer",offerState:"/pocket/desktop/offerState",cancel:"/pocket/desktop/cancel",release:"/pocket/desktop/release"});
const Q=["workspace","session","generation"],D=["version",...Q,"phase"],is=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
export const desktopId=s=>typeof s==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(s);
export const desktopLabel=s=>typeof s==="string"&&s.length<41&&s.trim()===s&&/^[\p{L}\p{N} _‐-]+$/u.test(s);
export const desktopText=s=>typeof s==="string"&&s.trim().length>0&&Buffer.byteLength(s)<=8192&&!/^[!/]/u.test(s.trimStart())&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s.replace(/[\n\t]/gu,""));
const need=x=>{if(!x)throw Object.assign(new Error("invalid_input"),{code:"invalid_input"});};
const fields={list:[],recovery:Q,recover:[...Q,"recovery","confirm"],read:Q,create:["workspace","requestId"],claim:Q,send:[...Q,"writer","requestId","text"],offer:[...Q,"writer","requestId"],offerState:[...Q,"writer","offer"],cancel:[...Q,"writer","offer"],release:[...Q,"writer"]};
export const desktopSession=s=>desktopId(s)||typeof s==="string"&&s[14]==="7"&&desktopId(s.slice(0,14)+"4"+s.slice(15));
export function checkDesktopRequest(op,p){need(Object.hasOwn(fields,op)&&is(p,fields[op]));for(const k of fields[op])need(k==="text"?desktopText(p[k]):k==="confirm"?p[k]==="recover-this-desktop-seat":k==="session"?desktopSession(p[k]):desktopId(p[k]));return Object.freeze({...p});}
const phases=new Set(["live","sleeping","reserved","opening","uncertain"]);
function row(r,w){need(is(r,D)&&r.version===1&&r.workspace===w&&Q.every(k=>k==="session"?desktopSession(r[k]):desktopId(r[k]))&&phases.has(r.phase));return Object.freeze({...r});}
export function checkDesktopReply(op,p,r){
 checkDesktopRequest(op,p);
 if(op==="list"){need(is(r,["version","workspace","label","sessions"])&&r.version===1&&desktopId(r.workspace)&&desktopLabel(r.label)&&Array.isArray(r.sessions)&&r.sessions.length<=16);const sessions=r.sessions.map(x=>row(x,r.workspace));need(new Set(sessions.map(x=>x.session)).size===sessions.length);return Object.freeze({...r,sessions:Object.freeze(sessions)});}
 if(op==="create")return row(r,p.workspace);
 const fields={recovery:["recovery"],recover:["writer","state"],claim:["writer","state"],send:["requestId","status"],offer:["offer","expiresAt","state"],cancel:["state"],release:["state"],offerState:["offer","state"],read:["messages","truncated"]};
 need(is(r,["version",...Q,...fields[op]])&&r.version===1&&Q.every(k=>r[k]===p[k]));
 if(op==="recovery"){need(r.recovery===null||is(r.recovery,["id","expiresAt"])&&desktopId(r.recovery.id)&&Number.isSafeInteger(r.recovery.expiresAt)&&r.recovery.expiresAt>0);return Object.freeze({...r,recovery:r.recovery?Object.freeze({...r.recovery}):null});}
 if(op==="claim"||op==="recover")need(desktopId(r.writer)&&r.state==="desktop");
 if(op==="send")need(p.requestId===r.requestId&&["admitted_not_completed","unknown"].includes(r.status));
 if(op==="offer")need(desktopId(r.offer)&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>0&&r.state==="offered");
 if(op==="cancel")need(r.state==="desktop");if(op==="release")need(r.state==="released");
 if(op==="offerState")need(r.offer===p.offer&&["offered","accepted","expired","cancelled"].includes(r.state));
 if(op==="read"){need(typeof r.truncated==="boolean"&&Array.isArray(r.messages)&&r.messages.length<=100);let bytes=0;const messages=r.messages.map(m=>{need(is(m,["role","text"])&&["user","assistant"].includes(m.role)&&typeof m.text==="string");bytes+=Buffer.byteLength(m.text);return Object.freeze({...m});});need(bytes<=65536);return Object.freeze({...r,messages:Object.freeze(messages)});}
 return Object.freeze({...r});
}
