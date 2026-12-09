// SPDX-License-Identifier: Apache-2.0
// Default-layout admission only. No mkdir, config load, migration, CLI, file content,
// or returned path. Both the owner TUI and the host must opt into the same scope.
import * as nativeFS from "node:fs";
import {homedir} from "node:os";
import * as posix from "node:path/posix";

function absolute(value){
  return typeof value==="string"&&value!=="/"&&value.length<=4095&&posix.isAbsolute(value)&&
    posix.resolve(value)===value&&!/[\u0000-\u001f\u007f-\u009f\\\u202a-\u202e\u2066-\u2069]/u.test(value);
}
const inside=(p,dir)=>p===dir||p.startsWith(dir+"/");
const empty=v=>v===undefined||v==="";
function tree(fs,file,home,uid,{allowMissing=false,ownerLease=false}={}){
  // ENOENT may denote the FIRST genuinely missing component only. Check ancestors
  // individually so an absent child underneath a dangling symlink, foreign replaceable
  // directory or inaccessible mount is not mistaken for an unmigrated layout.
  let p="/";
  for(const component of ["",...file.slice(1).split("/")]){
    if(component)p=posix.join(p,component);
    let st;try{st=fs.lstatSync(p);}catch(e){if(allowMissing&&e?.code==="ENOENT")return "missing";throw e;}
    if(!st?.isDirectory()||st.isSymbolicLink()||typeof st.uid!=="number"||typeof st.mode!=="number")return "unsafe";
    // The user's home, project and runtime trees must be theirs. Permit ordinary
    // safe root-owned ancestors and sticky /tmp as an ANCESTOR, not the target.
    if(inside(p,home)?st.uid!==uid:!(st.uid===uid||st.uid===0))return "unsafe";
    if((st.mode&0o022)!==0&&!(p!==file&&!inside(p,home)&&st.uid===0&&(st.mode&0o1000)!==0))return "unsafe";
    if(ownerLease&&p===file&&(st.uid!==uid||(st.mode&0o077)!==0))return "unsafe";
  }
  return fs.realpathSync(file)===file?"present":"unsafe";
}
function xdgAbsent(fs,base,home,uid){
  if(!absolute(base))return false;
  const s=tree(fs,base,home,uid,{allowMissing:true});if(s==="unsafe")return false;
  if(s==="missing")return true;
  // Any object, including a dangling link or regular file, is ambiguous. We
  // reject even though an upstream existsSync() could return false on error.
  try{fs.lstatSync(posix.join(base,"omp"));return false;}catch(e){return e?.code==="ENOENT";}
}
/**
 * True only for the ordinary native Linux archive/ownership layout. Failures
 * are booleans: do not surface filesystem errors, names or user paths remotely.
 * sessionDir is ctx.sessionManager.getSessionDir(), NOT the project cwd, a
 * registry-provided file, or the common sessions root. Test seams are host-local.
 */
export function checkDefaultHistoryLayout({
  home=homedir(),env=process.env,sessionDir,requireSessionDir=false,fs=nativeFS,
}={}){
  try{
    if(process.platform!=="linux"||typeof process.getuid!=="function"||!absolute(home)||
       !env||typeof env!=="object"||typeof requireSessionDir!=="boolean")return false;
    const uid=process.getuid(),agent=posix.join(home,".omp","agent"),root=posix.join(agent,"sessions");
    if((!empty(env.HOME)&&env.HOME!==home)||(!empty(env.PI_CONFIG_DIR)&&env.PI_CONFIG_DIR!==".omp")||
       (!empty(env.PI_CODING_AGENT_DIR)&&env.PI_CODING_AGENT_DIR!==agent)||
       !empty(env.PI_CODING_AGENT_SESSION_DIR)||!empty(env.PI_TEST_SESSION_OWNERS_DIR))return false;
    for(const k of ["OMP_PROFILE","PI_PROFILE"]){const v=env[k];if(!empty(v)&&v!=="default")return false;}
    if(tree(fs,home,home,uid)!=="present")return false;
    // Of the XDG variables only DATA and STATE change sessionsRoot and the global
    // lease namespace (OMP 19.4.9 utils/dirs.ts:440–498,1214,1338). Cache/config
    // contents have no bearing on either path and are never enumerated or read.
    for(const k of ["XDG_DATA_HOME","XDG_STATE_HOME"]){const base=env[k];if(!empty(base)&&!xdgAbsent(fs,base,home,uid))return false;}
    if(tree(fs,root,home,uid,{allowMissing:!requireSessionDir&&!sessionDir})==="unsafe")return false;
    if(tree(fs,posix.join(home,".omp","run","session-owners"),home,uid,{allowMissing:true,ownerLease:true})==="unsafe")return false;
    if(sessionDir===undefined||sessionDir===null)return !requireSessionDir;
    if(!absolute(sessionDir)||posix.dirname(sessionDir)!==root)return false;
    const leaf=posix.basename(sessionDir);
    if(!leaf||leaf.startsWith(".")||Buffer.byteLength(leaf)>255)return false;
    return tree(fs,sessionDir,home,uid)==="present";
  }catch{return false;}
}
