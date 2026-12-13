import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {checkJournalDirectory,validateBlankTree} from '../daemon/src/pocket-owned-observer.mjs';

const model={type:'model_change',model:'provider/default',resolvedModelIsFallback:false};
const thinking={type:'thinking_level_change',thinkingLevel:'high',configured:null};
const activate={type:'custom',customType:'session_activation'};
const tier={type:'service_tier_change',serviceTier:null};
function chain(...entries){
  const tree=[];let children=tree,leafId=null;
  for(const fields of entries){
    const entry={parentId:leafId,id:String(entries.length-entries.indexOf(fields)).padStart(8,'0'),
      timestamp:'2026-12-12T01:00:00.000Z',runtime:{version:'19.4.11'},...fields};
    leafId=entry.id;
    const node={entry,children:[]};children.push(node);children=node.children;
  }
  return {tree,leafId};
}
test('only initial stock RPC may select a model before activation',()=>{
  const initial=chain(model,thinking,activate);
  assert.equal(validateBlankTree(initial,true).length,3);
  assert.throws(()=>validateBlankTree(initial),/not-startup-sequence/);
  assert.equal(validateBlankTree(chain(activate,thinking,tier)).length,3);
  for(const extra of [{model:'free text'},{resolvedModelIsFallback:true},{payload:'message'},{model:'a/b\nc'}])
    assert.throws(()=>validateBlankTree(chain({...model,...extra},thinking,activate),true));
  for(const entries of [[activate,model],[model,activate,thinking],[model,thinking,{...thinking}],[model,{type:'message'}]])
    assert.throws(()=>validateBlankTree(chain(...entries),true));
});
test('only the exact empty private journal sidecar can coexist with the journal',{skip:process.platform!=='linux'},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pocket-observer-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const name='fixture.jsonl',journal=path.join(dir,name),lock=path.join(dir,'.'+name+'.lock.os');
  const check=()=>checkJournalDirectory(dir,name);
  fs.writeFileSync(journal,'');check();
  fs.writeFileSync(lock,'',{mode:0o600});check();
  fs.chmodSync(lock,0o666);assert.throws(check);fs.chmodSync(lock,0o600);
  fs.writeFileSync(lock,'x');assert.throws(check);fs.unlinkSync(lock);
  fs.symlinkSync(journal,lock);assert.throws(check);fs.unlinkSync(lock);
  fs.linkSync(journal,lock);assert.throws(check);fs.unlinkSync(lock);
  fs.writeFileSync(lock+'.extra','');assert.throws(check);
});

import {isOwnedResumeTail} from '../daemon/src/pocket-owned-worker.mjs';
test('stock signal exits link the sealed leaf to the reactivated session',()=>{
  for(const reason of ['sigint','sigterm','SIGINT','SIGTERM']){
    const exit={type:'custom',customType:'session_exit',data:{kind:'signal',reason,recordedAt:'2026-12-12T01:00:00.000Z'}};
    const tree=chain(exit,activate);
    tree.tree[0].entry.parentId='oldLeaf';
    assert.equal(isOwnedResumeTail(tree,'oldLeaf'),true);
    assert.equal(isOwnedResumeTail(tree,'otherLeaf'),false);
    exit.data.reason='unverified';
    assert.equal(isOwnedResumeTail(tree,'oldLeaf'),false);
    exit.data.reason='sigint';exit.data.kind='normal';
    assert.equal(isOwnedResumeTail(tree,'oldLeaf'),false);
  }
});
