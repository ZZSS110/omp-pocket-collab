// SPDX-License-Identifier: Apache-2.0
// Owner-local only. Installing this optional command neither grants a phone
// access nor touches OMP settings, shell profiles, PATH or existing sessions.
import * as fs from "node:fs";
import * as path from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { pocketStockBanner, pocketRuntimeIdentityError, pocketRegistryOwns } from "./runtime-policy.mjs";
const run = promisify(execFile);
const self = fileURLToPath(import.meta.url);
const parent = path.dirname;
const flags = fs.constants;
const uid = () => process.getuid?.();
const fail = code => { throw Object.assign(new Error(code), {code}); };
const need = (ok, code = "shortcut_unsafe") => { if (!ok) fail(code); };
const safePath = s => typeof s === "string" && path.isAbsolute(s) &&
  path.normalize(s) === s && !/[\u0000-\u001f\u007f]/u.test(s) && s.length < 4096;
const shellQuote = s => "'" + s.replaceAll("'", "'\\''") + "'";

// Walk parents too: O_NOFOLLOW alone only protects the final component.
// Root-owned sticky transit directories (e.g. /tmp) are the only writable
// ancestors accepted. Each user-owned destination directory is checked.
function directory(dir, own = false) {
  need(safePath(dir));
  const chain = [];
  for (let p = dir; ; p = parent(p)) {
    chain.push(p);
    if (p === parent(p)) break;
  }
  for (const p of chain.reverse()) {
    const s = fs.lstatSync(p);
    const stickyTransit = p !== dir && s.uid === 0 && (s.mode & 0o1000) !== 0;
    need(s.isDirectory() && (s.uid === uid() || s.uid === 0) &&
      ((s.mode & 0o022) === 0 || stickyTransit) && !(p === dir && own && s.uid !== uid()));
  }
}
function file(p, executable = false) {
  need(safePath(p));
  directory(parent(p));
  const s = fs.lstatSync(p);
  need(s.isFile() && (s.uid === uid() || s.uid === 0) && !(s.mode & 0o6022));
  if (executable) fs.accessSync(p, flags.X_OK);
}
function makeDir(dir) {
  try { fs.mkdirSync(dir, {mode:0o700}); }
  catch (e) { if (e.code !== "EEXIST") throw e; }
  directory(dir, true);
}

// Resolve through the stock OMP that loaded this installed module, not PATH,
// cwd, chat input or a package name that Bun might download. Check again on
// every use so uninstall, disable and switching the registered package are
// respected. A moved binary/package needs an explicit new shortcut.
async function installed() {
  need(process.platform === "linux" && Number.isInteger(uid()) &&
    process.versions.bun && typeof process.execve === "function", "shortcut_unavailable");
  const omp = process.execPath;
  file(omp, true);
  file(self);
  const root = parent(parent(self));
  const launcher = path.join(root, "omp-pocket-plugin", "auto-launch.mjs");
  file(launcher);
  const env = {...process.env};
  delete env.BUN_BE_BUN;
  const options = {env, shell:false, encoding:"utf8", timeout:6000, maxBuffer:1024*1024};
  const version = await run(omp, ["--version"], options);
  need(pocketStockBanner(version.stdout), "shortcut_unsupported");
  const listed = await run(omp, ["plugin", "list", "--json"], options);
  const data = JSON.parse(listed.stdout);
  if (!pocketRegistryOwns(data, root)) {
    const link = path.join(homedir(), ".omp", "plugins", "node_modules", "omp-pocket");
    need(pocketRegistryOwns(data, link), "shortcut_unavailable");
    const st = fs.lstatSync(link);
    need(st.isSymbolicLink() && st.uid === uid() && fs.realpathSync(link) === root, "shortcut_unavailable");
  }
  return {omp, launcher};
}

function shortcutBytes(omp) {
  return Buffer.from("#!/bin/sh\n# OMP Pocket: owner-local launcher (v1).\n" +
    "export BUN_BE_BUN=1\nexec " + shellQuote(omp) + " --no-install " + shellQuote(self) + ' "$@"\n', "utf8");
}
function inspect(target, bytes) {
  let s;
  try { s = fs.lstatSync(target); }
  catch (e) { if (e.code === "ENOENT") return "absent"; throw e; }
  const match = x => x.isFile() && x.uid === uid() && (x.mode & 0o7777) === 0o700 &&
    x.nlink === 1 && x.size === bytes.length;
  if (!match(s)) return "occupied";
  const fd = fs.openSync(target, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const t = fs.fstatSync(fd);
    if (!match(t) || t.dev !== s.dev || t.ino !== s.ino) return "occupied";
    const b = Buffer.alloc(bytes.length + 1);
    const n = fs.readSync(fd,b,0,b.length,0);
    return n === bytes.length && bytes.equals(b.subarray(0,n)) ? "already" : "occupied";
  } finally { fs.closeSync(fd); }
}

/** Non-mutating probe. Never use unverified PATH binaries or read a foreign file. */
export async function inspectPocketShortcut() {
  const {omp} = await installed(), home = homedir();
  need(home !== path.parse(home).root);
  directory(home, true);
  const local = path.join(home, ".local"), bin = path.join(local,"bin");
  for (const dir of [local,bin]) {
    try { directory(dir,true); } catch(e) { if(e.code==="ENOENT")return {status:"absent"}; throw e; }
  }
  return {status:inspect(path.join(bin,"omp-pocket"),shortcutBytes(omp))};
}

/** Call only following an explicit local TUI action. No caller-supplied paths. */
export async function installPocketShortcut() {
  const {omp} = await installed();
  const home = homedir();
  need(home !== path.parse(home).root);
  directory(home, true);
  const local = path.join(home, ".local"), bin = path.join(local, "bin");
  makeDir(local); makeDir(bin);
  const dest = path.join(bin, "omp-pocket"), bytes = shortcutBytes(omp);
  const before = inspect(dest, bytes);
  if (before !== "absent") return {status:before};
  // Same-directory atomic no-replace link: never truncate or replace the
  // destination, even if a concurrent installation or unrelated file wins.
  const tmp = path.join(bin, ".omp-pocket-" + randomUUID());
  const fd = fs.openSync(tmp, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o700);
  let created = false;
  try {
    try { fs.writeFileSync(fd,bytes); fs.fchmodSync(fd,0o700); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    try { fs.linkSync(tmp,dest); created = true; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  } finally { fs.unlinkSync(tmp); }
  const after = inspect(dest,bytes);
  return {status:created && after === "already" ? "installed" : after === "already" ? "already" : "occupied"};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const {omp,launcher} = await installed();
    const args = process.argv.slice(2);
    // auto-launch performs its own consent, TTY, OMP/version and argument
    // checks. No shell, second session, remote input or additional commands.
    process.execve(omp, [omp, "--no-install", launcher, ...args], {...process.env, BUN_BE_BUN:"1"});
    fail("shortcut_unavailable");
  } catch (err) {
    console.error("OMP Pocket："+(err?.code==="shortcut_unsupported"?pocketRuntimeIdentityError:"当前启动器不可用。可用普通 omp 启动本地会话，并检查插件状态。"));
    process.exitCode = 1;
  }
}
