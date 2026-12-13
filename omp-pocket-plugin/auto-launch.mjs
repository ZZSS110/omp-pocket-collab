// SPDX-License-Identifier: Apache-2.0
// Owner terminal ONLY. Start a new OMP TUI with a private per-process overlay.
// No module-load work, no global/project edits, no remote route or process attachment.
import {pocketRootPath,cleanPocketChildEnv} from "../daemon/src/pocket-layout.mjs";
import * as fs from "node:fs";
import * as path from "node:path";
import {homedir} from "node:os";
import {randomUUID} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath,pathToFileURL} from "node:url";
import {pocketStockBanner,pocketRuntimeIdentityError,pocketRegistryOwns,pocketDirectoryContract,pocketEffectiveConfig,pocketCheckListedToggle} from "./runtime-policy.mjs";
const ownRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const exec=promisify(execFile), uid=()=>process.getuid?.();
const deny=code=>{const e=new Error(code);e.code=code;throw e;};
const need=(yes,code)=>{if(!yes)deny(code);};
const plain=v=>v!==null && typeof v==="object" && !Array.isArray(v);
const uuid=v=>typeof v==="string" && v.length===36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(v);
const ACCESS=new Set(["view","control"]);
const KEYS=["collab.autoStart","collab.relayUrl","collab.webUrl"];
const safePath=p=>typeof p==="string"&&path.isAbsolute(p)&&p===path.normalize(p)&&!/[\u0000-\u001f\u007f]/u.test(p)&&p.length<4096;
const envForOmp=cleanPocketChildEnv;

function authority(s){
  const origin=s?.relayOrigin,phone=s?.trustedPhone,match=/^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/u.exec(typeof origin==="string"?origin:"");
  need(s?.enabled===true&&match&&Number(match[1])>=1024&&Number(match[1])<=65535&&phone?.paired===true&&
    uuid(phone.deviceId)&&ACCESS.has(phone.access)&&Array.isArray(s.devices)&&
    s.devices.filter(d=>d?.deviceId===phone.deviceId).length===1,"auto_launch_not_enrolled");
  const d=s.devices.find(p=>p.deviceId===phone.deviceId);
  need(typeof d.fingerprint==="string"&&/^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/u.test(d.fingerprint),"auto_launch_not_enrolled");
  return {origin,port:Number(match[1]),access:phone.access,deviceId:phone.deviceId,fingerprint:d.fingerprint};
}
function same(a,b){return ["origin","access","deviceId","fingerprint"].every(k=>a[k]===b[k]);}
function validArgs(args){
  need(Array.isArray(args)&&args.length<=3,"auto_launch_arguments");
  const out=[];let model=false,cont=false;
  for(let i=0;i<args.length;i++){
    const flag=args[i];
    if(flag==="--resume")deny("auto_launch_resume_scope");
    if(flag==="--continue"&&!cont){cont=true;out.push(flag);continue;}
    if(flag==="--model"&&!model){const v=args[++i];need(typeof v==="string"&&v.length<=180&&/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/u.test(v),"auto_launch_arguments");
      model=true;out.push(flag,v);continue;}
    deny("auto_launch_arguments");
  }
  return out;
}
// Some Bun versions consume the first "--" after the script name already.
export function pocketLocalTuiArgs(raw){
  need(Array.isArray(raw),"auto_launch_arguments");return validArgs(raw[0]==="--"?raw.slice(1):raw);
}
function privateDirectory(p,leaf=true) {
  need(Number.isSafeInteger(uid())&&safePath(p)&&p!==path.parse(p).root,"auto_launch_storage");
  const parts=[];for(let d=p;;d=path.dirname(d)){parts.push(d);if(path.dirname(d)===d)break;}
  for(const d of parts.reverse()){
    const m=fs.lstatSync(d);
    need(m.isDirectory()&&(m.uid===0||m.uid===uid())&&
      ((m.mode&0o022)===0 || (d!==p&&m.uid===0&&(m.mode&0o1000)!==0)),"auto_launch_storage");
    if(d===p&&leaf)need(m.uid===uid()&&(m.mode&0o077)===0,"auto_launch_storage");
  }
}
function privateOverlay(ownerDir,a,scope){
  // No request chooses a path. The native consent directory must ALREADY exist
  // and be private; never create/enable a missing host configuration.
  privateDirectory(ownerDir);
  const dir=path.join(ownerDir,"launch-overlays");
  try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e?.code!=="EEXIST")throw e;}
  privateDirectory(dir);
  // Immutable per origin/scope: OMP watches --config for the lifetime of the TUI.
  // Do not unlink on exec or overwrite a file used by another running session.
  const file=path.join(dir,`loopback-${a.port}-${scope}-v1.yml`);
  const body=JSON.stringify({collab:{relayUrl:a.origin,webUrl:"",autoStart:scope}})+"\n";
  function verify(){
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const s=fs.fstatSync(fd);
      need(s.isFile()&&s.uid===uid()&&(s.mode&0o077)===0&&s.nlink===1&&s.size===Buffer.byteLength(body),"auto_launch_storage");
      const buf=Buffer.alloc(Buffer.byteLength(body)+1);
      need(fs.readSync(fd,buf,0,buf.length,0)===buf.length-1&&buf.toString("utf8",0,buf.length-1)===body,"auto_launch_storage");
    }finally{fs.closeSync(fd);}
  }
  try{verify();return file;}catch(e){if(e?.code!=="ENOENT")throw e;}
  const tmp=path.join(dir,".new-"+randomUUID());const fd=fs.openSync(tmp,"wx",0o600);
  try{
    try{fs.writeFileSync(fd,body);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    // Publish complete bytes without replacing a competing target. The second
    // name lives only during this syscall pair; fail closed if linking is unsupported.
    try{fs.linkSync(tmp,file);}catch(e){if(e?.code!=="EEXIST")throw e;}
  }finally{fs.unlinkSync(tmp);}
  verify();return file;
}

async function runCli(exe,args,{cwd,env}){
  try{const {stdout}=await exec(exe,args,{cwd,env,shell:false,encoding:"buffer",maxBuffer:1024*1024,timeout:5500,killSignal:"SIGKILL"});
    try{return new TextDecoder("utf-8",{fatal:true}).decode(stdout);}finally{if(Buffer.isBuffer(stdout))stdout.fill(0);}
  }catch{deny("auto_launch_inspection");}
}
function parse(text){
  need(typeof text==="string"&&Buffer.byteLength(text)<=1024*1024,"auto_launch_inspection");let v;
  try{v=JSON.parse(text);}catch{deny("auto_launch_inspection");}
  need(plain(v),"auto_launch_inspection");return v;
}
function constrain(raw,a,scope){
  if(Object.hasOwn(raw,KEYS[0])){
    const v=raw[KEYS[0]];
    if(v==="off")deny("auto_launch_project_off");
    need(ACCESS.has(v),"auto_launch_inspection");
    if(v==="view")scope="view";
  }
  if(Object.hasOwn(raw,KEYS[1]))need(raw[KEYS[1]]===a.origin,"auto_launch_foreign_origin");
  if(Object.hasOwn(raw,KEYS[2]))need(raw[KEYS[2]]===""||raw[KEYS[2]]==="http://127.0.0.1:"+a.port,"auto_launch_foreign_origin");
  return scope;
}
// Official v19.4.9 has no single-key --scope project read. Ask its registry
// for that *one layer*; extraction never logs/retains other settings or stdout.
function projectFieldsFrom(src){
  const result={};
  for(const k of KEYS)if(Object.hasOwn(src,k)){
    const v=src[k];need(plain(v)&&Object.hasOwn(v,"value")&&typeof v.value==="string","auto_launch_inspection");result[k]=v.value;
  }return result;
}
function ambientOverlays(env,cwd,home){
  if(env.PI_CONFIG_FILES===undefined || env.PI_CONFIG_FILES==="")return [];
  need(typeof env.PI_CONFIG_FILES==="string"&&env.PI_CONFIG_FILES.length<4096,"auto_launch_inspection");
  const paths=env.PI_CONFIG_FILES.split(path.delimiter).filter(Boolean);
  need(paths.length<=8,"auto_launch_inspection");
  return paths.map(v=>{
    need(!/[\u0000-\u001f\u007f]/u.test(v)&&(!v.startsWith("~")||v.startsWith("~/")),"auto_launch_inspection");
    const f=path.resolve(cwd,v.startsWith("~/")?path.join(home,v.slice(2)):v);need(safePath(f),"auto_launch_inspection");return f;
  });
}

/** Local-only helper. readConsent/run/executable/paths are host-owned test/runtime
 * dependencies; no peer or payload may call this. The returned argv owns no keys.
 * All signed host consumers must STILL validate current scope when joining/sending. */
export async function preparePocketAutoLaunch({readConsent,executable=process.execPath,cwd=process.cwd(),ownerDir=path.join(pocketRootPath(),"native-collab"),
  args=[],env=process.env,home=homedir(),run=runCli}={}) {
  need(typeof readConsent==="function"&&typeof run==="function"&&safePath(executable)&&safePath(cwd),"auto_launch_inspection");
  const safeArgs=validArgs(args),clean=envForOmp(env),probes={...clean};delete probes.PI_CONFIG_FILES;
  // A custom session root could serve a different cwd under --continue. Refuse
  // that combination; use ordinary OMP or start a fresh opted-in TUI instead.
  if(safeArgs.includes("--continue") && env.PI_CODING_AGENT_SESSION_DIR)deny("auto_launch_arguments");
  const version=await run(executable,["--version"],{cwd,env:probes});
  // The registry, config provenance and startup order are verified on this release.
  // No best-effort fallback to an unverified OMP core.
  need(pocketStockBanner(version),"auto_launch_unsupported");
  const a=authority(readConsent()),overlays=ambientOverlays(clean,cwd,home);
  const argsFor=(...items)=>run(executable,items,{cwd,env:probes});
  // A local install is registered under its user link, while Bun resolves
  // import.meta.url to the package directory. Only accept that specific link.
  const registry=parse(await argsFor("plugin","list","--json"));
  const userLink=path.join(home,".omp","plugins","node_modules","omp-pocket");
  const registered=()=>{
    if(pocketRegistryOwns(registry,ownRoot))return true;
    if(!pocketRegistryOwns(registry,userLink))return false;
    try{
      const s=fs.lstatSync(userLink);
      return s.isSymbolicLink()&&s.uid===uid()&&fs.realpathSync(userLink)===ownRoot;
    }catch{return false;}
  };
  need(registered(),"auto_launch_plugin_not_enabled");
  const inspect=async(code,...items)=>{try{return parse(await argsFor(...items));}catch{deny(code);}};
  const dir=await inspect("auto_launch_registry_contract","collab","list","--json");
  need(pocketDirectoryContract(dir),"auto_launch_registry_contract");
  const effective=async(files)=>pocketEffectiveConfig(await inspect("auto_launch_config_contract","config","list","--json",...files.flatMap(f=>["--config",f])));
  // Read the CLI's actual schema: older stock has disabledExtensions only; newer stock also exposes enabledExtensions.
  // Never assume an absent (or present) field from the digits in --version.
  await effective(overlays);
  // Config get(default=off) cannot distinguish the default from an explicit owner off.
  let scope=a.access;
  for(const layer of ["global","project"]){
    const cfg=await inspect("auto_launch_config_contract","config","list","--scope",layer,"--json");
    if(Object.hasOwn(cfg,"disabledExtensions"))pocketCheckListedToggle(cfg.disabledExtensions);
    scope=constrain(projectFieldsFrom(cfg),a,scope);
  }
  if(overlays.length){
    // The scope-aware CLI omits --config layers. Place a known base FIRST, then
    // reapply the real ambient overlays in their documented order. Probe ONLY
    // the three relevant settings so explicit off/view/other origins survive.
    const base=privateOverlay(ownerDir,a,scope),fixed=[base,...overlays].flatMap(f=>["--config",f]);
    const result={};
    for(const key of KEYS){
      const r=parse(await run(executable,["config","get",key,"--json",...fixed],{cwd,env:probes}));
      need(r.key===key&&typeof r.value==="string","auto_launch_inspection");result[key]=r.value;
    }
    scope=constrain(result,a,scope);
  }
  const overlay=privateOverlay(ownerDir,a,scope);
  const final=await effective([...overlays,overlay]);
  need(final.scope===scope&&final.relay===a.origin&&final.web==="","auto_launch_overlay_contract");
  // Caller's args cannot smuggle --config, arbitrary paths, prompts, subcommands,
  // takeovers, gateway selection, role/port or peer IDs. Pin our layer LAST.
  const argv=Object.freeze([...safeArgs,"--config",overlay]);
  const recheck=()=>{need(registered(),"auto_launch_plugin_not_enabled");const now=authority(readConsent());need(same(now,a),"auto_launch_changed");privateOverlay(ownerDir,a,scope);return true;};
  recheck();
  return Object.freeze({executable,argv,scope,relayOrigin:a.origin,recheck});
}

const NOTES={
 auto_launch_not_enrolled:"请先在 OMP 中用 /pocket auto on 明确选择并授权一部已经配对的手机。",
 auto_launch_project_off:"用户、项目或已有配置覆盖层明确关闭了 Collab；没有启动或修改会话。",
 auto_launch_foreign_origin:"用户、项目或已有配置覆盖层指定了其他 Collab 中继；为避免发往外部，未启动。原有 omp 命令不变。",
 auto_launch_resume_scope:"上游 --resume 选择器可以切到其他项目，无法预先确认其分享设置。请进入原项目后用 --continue，或按原方式打开私有会话。",
 auto_launch_arguments:"只接受空参数，或在 -- 后提供不带值的 --continue、--model MODEL。不能传路径、提示或额外配置。",
 auto_launch_storage:"本机覆盖层位置、权限或内容不安全；未启动 OMP。",
 auto_launch_inspection:"无法完整核实本机配置；未启动 OMP，也未改写设置。",
 auto_launch_unsupported:pocketRuntimeIdentityError,
 auto_launch_registry_contract:"当前 OMP 未提供可验证的原生协作列表协议（collab list --json）。未启动协作，可用普通 omp 继续工作。",
 auto_launch_config_contract:"当前 OMP 未提供可验证的配置作用域或协作设置。未启动协作，可用普通 omp 继续工作。",
 auto_launch_extension_contract:"无法验证当前 OMP 的扩展启停配置。未启动协作，可用普通 omp 继续工作。",
 auto_launch_overlay_contract:"当前 OMP 未按预期应用仅限本机的协作配置。未启动协作，可用普通 omp 继续工作。",
 auto_launch_extension_disabled:"配置中存在 OMP Pocket 扩展禁用项，启动器不会替你跨过。可以用普通 omp 继续本地会话。",
 auto_launch_plugin_not_enabled:"OMP Pocket 未注册、被停用，或启动器不是当前安装的插件。未启动协作；可用普通 omp 继续本地会话。",
 auto_launch_changed:"检查期间手机授权发生变化；未启动。",
 auto_launch_tty:"请在主机的交互式终端运行；手机没有远程进程启动入口。",
};
// A local interactive launch can restore the already enrolled daemon after
// reboot. Never create an enrollment or request new credentials here.
export async function ensurePocketHost(getHost,readConsent,cwd){
  const before=authority(readConsent());
  let host=await getHost({operation:"status"});
  const status=await host.status();
  if(status?.running===false && status.paired===true){
    need(same(before,authority(readConsent())),"auto_launch_not_enrolled");
    host=await getHost({operation:"login",cwd});
  }
  return async()=>{
    const s=await host.status();
    need(s?.running===true&&s.nativeReady===true&&same(before,authority(readConsent())),"auto_launch_not_enrolled");
  };
}
async function main(){
  const raw=process.argv.slice(2);if(raw[0]==="--help"&&raw.length===1){console.log("OMP Pocket: start a local collaborating TUI. Usage: auto-launch.mjs [-- [--continue] [--model MODEL]]");return;}
  need(process.platform==="linux" && process.env.BUN_BE_BUN==="1" && !!process.versions.bun && typeof process.execve==="function","auto_launch_unsupported");
  need(process.stdin.isTTY && process.stdout.isTTY,"auto_launch_tty");
  // Embedded Bun consumes a single -- after the script path on Linux. Both
  // spellings still go through the exact same fixed allowlist, never raw passthrough.
  const ownerArgs=pocketLocalTuiArgs(raw);
  const {getNativeConsentStatus}=await import("../daemon/src/native-collab-consent.mjs");
  const readConsent=()=>getNativeConsentStatus();
  const {getHost}=await import("./host-supervisor.mjs");
  const checked=await ensurePocketHost(getHost,readConsent,process.cwd());
  await checked();
  const plan=await preparePocketAutoLaunch({readConsent,args:ownerArgs});await checked();
  plan.recheck();
  fs.writeSync(2,"OMP Pocket：已为配对手机开启协作。切换会话仍沿用此设置。仅本地使用请退出后运行 command omp。\n");
  // Replace only THIS new local launcher, retaining its foreground TTY. No
  // terminal handoff, attach, SSH, existing process manipulation or network.
  process.execve(plan.executable,[plan.executable,...plan.argv],{...envForOmp(process.env),OMP_POCKET_CONTEXT_OWNER_PID:String(process.pid)});
  deny("auto_launch_unsupported");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{await main();}catch(e){console.error("OMP Pocket: "+(NOTES[e?.code]??"本机检查失败；没有更改 OMP 设置。"));process.exitCode=1;}
}
