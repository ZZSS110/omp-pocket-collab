// SPDX-License-Identifier: Apache-2.0
// Standing authorization only. The pinned single-account relay exposes the same
// named account marker on its authenticated /me and opposite-role /devices/:id.
// General DSH memberships (including QR or ownerless scopes) do not prove this.
// The remote client supplies neither a server URL, principal nor bearer token.
import {createHash} from 'node:crypto';
const hash=v=>createHash('sha256').update(v).digest('hex');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
const canonical=v=>typeof v==='string'&&v.length&&Buffer.byteLength(v)<=254&&v===v.trim()&&!/[\x00-\x1f\x7f-\x9f]/u.test(v)&&!/^dsh-device:/i.test(v);
const token=v=>typeof v==='string'&&v.length>=16&&v.length<=8192&&!/[^\x21-\x7e]/.test(v);
const ts=v=>Number.isSafeInteger(v)&&v>0;
const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
const denied=()=>{throw Object.assign(Error('native_consent_account'),{code:'native_consent_account'});};
export function exactAccountOrigin(s){
  if(typeof s!=='string'||s.length>2048||!/^https:\/\/[^/?#@\\\s]+\/?$/u.test(s))return null;
  try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;}catch{return null;}
}
// Non-secret projection for synchronous final queue guards, not self-reported remote data.
// The login account is server canonical (not what the user typed). The minimal relay
// compares it case-sensitively; lowercasing creates an authorization collision.
export function namedAccountMetadata(x){
  if(!record(x)||x.schemaVersion!==1||x.authorizationMethod!=='account'||!canonical(x.account)||!uuid(x.deviceId)||
      (x.accountKind!==undefined&&x.accountKind!=='standard')||x.pairingRestricted===true||x.inboundOnly===true||
      (x.pairingRestricted!==undefined&&typeof x.pairingRestricted!=='boolean')||(x.inboundOnly!==undefined&&typeof x.inboundOnly!=='boolean')||
      !token(x.accessToken)||!token(x.refreshToken)||!ts(x.accessTokenExpiresAt)||!ts(x.refreshTokenExpiresAt))return null;
  const origin=exactAccountOrigin(x.serverUrl);if(!origin)return null;
  return Object.freeze({hostId:x.deviceId,origin,marker:'account:'+hash(x.account).slice(0,16),
    binding:hash(JSON.stringify(['omp-pocket/standing-account/v1',origin,x.deviceId,x.account])),
    accessUntil:x.accessTokenExpiresAt,refreshUntil:x.refreshTokenExpiresAt});
}
function keyHash(s){
  if(typeof s!=='string'||!/^[a-zA-Z0-9_-]{43}$/.test(s))return null;
  const b=Buffer.from(s,'base64url');return b.length===32&&b.toString('base64url')===s?hash(b):null;
}
async function body(response){
  if(!response.body?.getReader||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))denied();
  const r=response.body.getReader(),buf=[];let n=0;
  try{for(;;){const q=await r.read();if(q.done)break;n+=q.value.byteLength;if(n>16384){void r.cancel().catch(()=>{});denied();}buf.push(q.value);}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buf)));}finally{r.releaseLock();}
}
const knownErr=x=>x?.error?.code==='METHOD_NOT_FOUND'&&x.error.retryable===false;
// Only the upstream account-only self-hosted profile has this exact evidence.
// Full QR-enabled relays also assign no-login QR phones to an existing named owner;
// they must provide a future affirmative account-provenance protocol to enable this.
export async function verifyNamedPhone({serverUrl,hostBinding,member,metadata,readCredential,refreshAccount,fetcher=fetch,now=Date.now,onFailure}){
  const origin=exactAccountOrigin(serverUrl);
  // Local troubleshooting only. A diagnostic observer receives a bounded enum
  // on rejection; an observer throwing cannot change the authorization decision.
  const reject=reason=>{try{onFailure?.(reason);}catch{}return false;};
  let stage="relay_unavailable";
  try{
    if(!origin||origin!==metadata?.origin||member?.membershipId!==metadata.marker||!uuid(member?.id)||!member?.keyHash||
        !metadata.refreshUntil||metadata.refreshUntil<=now()+30000)return reject('account_rejected');
    if(metadata.accessUntil<=now()+90000){
      if(typeof refreshAccount!=='function'||await refreshAccount()!==true)return reject('relay_unavailable');
    }
    const raw=readCredential(),fresh=namedAccountMetadata(raw);
    if(!fresh||fresh.binding!==metadata.binding||fresh.marker!==member.membershipId||fresh.accessUntil<=now()+3000||fresh.refreshUntil<=now())return reject('account_rejected');
    const timeout=AbortSignal.timeout(12000);
    const request=async(path)=>{
      const url=origin+path;
      const response=await fetcher(url,{method:'GET',headers:{authorization:'Bearer '+raw.accessToken,accept:'application/json'},
        redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:timeout});
      // Native fetch response.url is exact (plus its path); mocks may have no URL.
      if(response.redirected||(response.url&&response.url!==url))denied();
      return response;
    };
    // The pinned self-hosted implementation intentionally does not offer QR membership API.
    // A general QR-capable deployment can return the same owner for a never-logged-in phone:
    // deny it, even if it also happens to use a similarly formatted membership marker.
    const profile=await request('/api/v1/device-memberships?limit=1');
    if(profile.status!==404)return reject(profile.status===401||profile.status===403?'account_rejected':
      profile.status>=500||profile.status===429?'relay_unavailable':'unsupported_relay');
    stage="unsupported_relay";
    if(!knownErr(await body(profile)))return reject('unsupported_relay');
    stage="relay_unavailable";
    const [a,b]=await Promise.all([request('/api/v1/me'),request('/api/v1/devices/'+member.id)]);
    if(a.status!==200||b.status!==200){
      const statuses=[a.status,b.status];
      return reject(statuses.some(v=>v===401||v===403)||b.status===404?'account_rejected':
        statuses.some(v=>v>=500||v===429)?'relay_unavailable':'unsupported_relay');
    }
    stage="unsupported_relay";
    const [host,phone]=await Promise.all([body(a),body(b)]);
    if(!record(host)||!record(phone)||host.deviceId!==fresh.hostId||host.role!=='host'||phone.deviceId!==member.id||phone.role!=='client'||
      host.membershipId!==fresh.marker||phone.membershipId!==fresh.marker||host.deviceId===phone.deviceId||
      [host,phone].some(d=>d.pairingRestricted===true||d.accountKind==='device_only'||d.authorizationMethod&&d.authorizationMethod!=='account'))return reject('account_rejected');
    const h=keyHash(host.identityKey),p=keyHash(phone.identityKey);
    if(!h||h===p||p!==member.keyHash||hash(host.deviceId+':'+h)!==hostBinding)return reject('channel_mismatch');
    // A password/account/credential transition during the fetch cannot complete stale enrollment.
    const end=namedAccountMetadata(readCredential());
    return !!end&&end.binding===fresh.binding&&end.marker===fresh.marker&&end.accessUntil>now()&&end.refreshUntil>now() || reject('account_changed');
  }catch{return reject(stage);}
}
