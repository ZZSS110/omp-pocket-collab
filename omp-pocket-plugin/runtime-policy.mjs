// SPDX-License-Identifier: Apache-2.0
// A banner identifies the CLI family; its release number does NOT select a contract.
const ENTRY_TOGGLE="extension-module:index"; // Stock derives "index" from the manifest's index.mjs.
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const pocketRuntimeIdentityError="无法确认当前进程是可执行的独立 Linux OMP（需要本机嵌入的 Bun）。本次 OMP Pocket 没有启动会话。可以用普通 omp 继续工作；是否共享仍按 OMP 自己的配置。";
export function pocketStockBanner(output) {
  if(typeof output!=="string"||output.length>128)return false;
  return /^omp\/[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/u.test(output.replace(/\r?\n$/u,""))&&!/[\r\n]/.test(output.replace(/\r?\n$/u,""));
}
export function pocketRegistryOwns(raw,root) {
  if(typeof root!=="string"||!Array.isArray(raw?.npm)||raw.npm.length>4096)return false;
  const match=raw.npm.filter(r=>r?.name==="omp-pocket");
  return match.length===1&&match[0].enabled===true&&match[0].path===root;
}
export function pocketDirectoryContract(v) {
  return v?.version===1&&Array.isArray(v.hosts)&&v.hosts.length<=128;
}
const obj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const strings=v=>Array.isArray(v)&&v.length<=16384&&v.every(x=>typeof x==="string"&&x.length<=4096);
export function pocketCheckListedToggle(row){
  if(!obj(row)||row.type!=="array"||!strings(row.value))fail("auto_launch_extension_contract");
  // OMP's CLI does not expose the loader's final decision when both named lists contain this id.
  // Do not turn an explicit disable back into a grant; no synthetic enable entry is ever injected.
  if(row.value.includes(ENTRY_TOGGLE))fail("auto_launch_extension_disabled");
}
export function pocketEffectiveConfig(raw){
  if(!obj(raw))fail("auto_launch_config_contract");
  pocketCheckListedToggle(raw.disabledExtensions);
  if(Object.hasOwn(raw,"enabledExtensions")&&(!obj(raw.enabledExtensions)||raw.enabledExtensions.type!=="array"||!strings(raw.enabledExtensions.value)))fail("auto_launch_extension_contract");
  const s=raw["collab.autoStart"],r=raw["collab.relayUrl"],w=raw["collab.webUrl"];
  if(s?.type!=="enum"||!["off","view","control"].includes(s.value)||r?.type!=="string"||typeof r.value!=="string"||w?.type!=="string"||typeof w.value!=="string")fail("auto_launch_config_contract");
  return {scope:s.value,relay:r.value,web:w.value};
}
