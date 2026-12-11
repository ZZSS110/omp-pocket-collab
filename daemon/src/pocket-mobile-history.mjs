// SPDX-License-Identifier: Apache-2.0
// Read only records explicitly exported by this owner to this standing enrollment.
// A stock worker or transcript cache identifies a session, not the account/device
// to which that owner released it. Never enumerate either, even from a private root.
import path from 'node:path';
import {randomBytes,createHmac} from 'node:crypto';
import {ownerSaveIds,ownerSaveMeta,readOwnerSave} from './pocket-mobile-owner-save.mjs';

const uuid=s=>typeof s==='string'&&s.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(s);
const need=(x,c='native_history_stale')=>{if(!x)throw Object.assign(Error(c),{code:c});};
export function createPocketMobileHistory({daemon,root,owner,current}){
  need(typeof current==='function'&&typeof root==='string'&&path.isAbsolute(root)&&uuid(owner),'native_history_unavailable');
  const now=()=>current()===true&&daemon?.options?.registryFile===path.join(root,'sessions.json')&&daemon.transcripts?.dir===path.join(root,'transcripts');
  return Object.freeze({current:now,openBook(scope){
    need(uuid(scope),'native_rpc_denied');
    const key=randomBytes(32);
    const tag=(...fields)=>createHmac('sha256',key).update(JSON.stringify(fields)).digest().subarray(0,24).toString('base64url');
    let epoch=0,book=new Map();
    function describe(id){
      const s=ownerSaveMeta(root,owner,scope,id);
      return s?{id,stamp:s.tag,ref:tag('record',owner,scope,id),revision:tag('revision',owner,scope,id,s.tag),title:'桌面主动保存',updatedAt:s.at}:null;
    }
    function listItems(){
      need(now(),'native_history_unavailable');
      return ownerSaveIds(root,owner,scope).map(describe).filter(Boolean).sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id)).slice(0,25);
    }
    function list(args,ok){
      need(!args.cursor);need(ok(),'native_rpc_denied');
      const items=listItems(),e=++epoch;book=new Map(items.map(x=>[x.ref,x]));
      const fresh=()=>e===epoch&&now()&&ok(),guard=()=>fresh()&&JSON.stringify(items)===JSON.stringify(listItems())&&fresh();
      return {value:{version:1,archives:items.map(({id,stamp,...row})=>row)},fresh,guard};
    }
    function read(args,ok){
      need(!args.cursor);need(now()&&ok(),'native_rpc_denied');
      const old=book.get(args.ref);need(old&&old.revision===args.revision);
      const e=epoch,x=describe(old.id);need(x&&x.revision===old.revision);
      const rows=readOwnerSave(root,owner,scope,old.id,x.stamp);
      const fresh=()=>e===epoch&&now()&&ok(),guard=()=>fresh()&&describe(old.id)?.revision===old.revision&&fresh();
      need(guard());return {value:{version:1,ref:args.ref,revision:args.revision,rows},fresh,guard};
    }
    return {list,read};
  }});
}
