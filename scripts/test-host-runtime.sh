#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Linux, non-root, clean source checkout, a local official OMP executable.
# No phone, real OMP home, AI provider, remote relay or package registry needed.
set -Eeuo pipefail
umask 077
repo="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
omp="$(realpath -- "${1:-$(type -P omp)}")"
[[ -x "$omp" && -r /proc/self/cmdline && $EUID != 0 ]] || { echo 'Use a non-root Linux account and an official standalone omp.' >&2; exit 1; }
[[ ! -e "$repo/node_modules" && ! -e "$repo/daemon/node_modules" ]] || { echo 'Use a clean checkout without installed workspace dependencies.' >&2; exit 1; }
temp="$(mktemp -d)"
state="$temp/home/.omp-mobile/daemon.json"
clean() {
  # Only signal our own disposable HOME + exact JS entry + original binary.
  if [[ -s "$state" ]]; then
    BUN_BE_BUN=1 "$omp" --no-install -e '
      const f=require("node:fs");try{
        const p=JSON.parse(f.readFileSync(process.argv[1])).pid;
        const read=k=>f.readFileSync("/proc/"+p+"/"+k,"utf8").split("\0");
        if(Number.isSafeInteger(p)&&p>1&&read("cmdline").includes(process.argv[2])&&read("environ").includes("HOME="+process.argv[3])&&f.realpathSync("/proc/"+p+"/exe")===f.realpathSync(process.execPath))process.kill(p,"SIGTERM");
      }catch{}' "$state" "$repo/daemon/src/server.mjs" "$temp/home"
  fi
  rm -rf -- "$temp"
}
trap clean EXIT
mkdir -p "$temp/bin" "$temp/home" "$temp/project"
for name in bash sh env dirname uname od tr flock mkdir cat; do ln -s -- "$(type -P "$name")" "$temp/bin/$name"; done
ln -s -- "$omp" "$temp/bin/omp"
iso() { env -i HOME="$temp/home" PATH="$temp/bin" CI=1 TERM=dumb LANG=C "$@"; }
js() { iso BUN_BE_BUN=1 "$temp/bin/omp" --no-install "$@"; }
iso bash -c '! command -v node && ! command -v npm && ! command -v bun'
iso bash "$repo/scripts/install-collab.sh" --check
iso bash "$repo/scripts/host-daemon.sh" --help >/dev/null
[[ ! -e "$state" ]]
# Fresh installs use 127.0.0.1:7390; don't run this smoke against an occupied port.
js -e 'const s=require("node:net").createServer();s.once("error",()=>{console.error("Loopback port 7390 is busy; no changes made.");process.exit(1)});s.listen(7390,"127.0.0.1",()=>s.close());'
iso bash "$repo/scripts/install-collab.sh" --project "$temp/project" --relay https://127.0.0.1:1 --no-resume --view-only
first="$(js -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync(process.argv[1])).pid))' "$state")"
iso bash "$repo/scripts/install-collab.sh" --project "$temp/project" --no-resume
js --input-type=module - "$state" "$first" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,realpathSync} from 'node:fs';
const s=JSON.parse(readFileSync(process.argv[2]));
assert.equal(s.pid,Number(process.argv[3])); // a same-runtime rerun never restarted it
assert.equal(realpathSync('/proc/'+s.pid+'/exe'),realpathSync(process.execPath));
assert.equal(s.relay,'https://127.0.0.1:1');
const consent=JSON.parse(readFileSync(process.env.HOME+'/.config/omp-mobile-live/policy.json'));
assert.equal(consent.enabled,true); assert.equal(consent.access,'view');
const token=new URL(s.pair).searchParams.get('token');
const r=await fetch(new URL('/status',s.url),{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(5000)});
assert.equal(r.status,200); const j=await r.json();
assert.equal(j.pid,s.pid); assert.equal(j.busySessions,0); assert.ok(j.relay);
JS
iso omp plugin list --json | js -e 'const j=JSON.parse(require("node:fs").readFileSync(0)); if(!j.npm.some(p=>p.name==="omp-mobile-workspace"&&p.enabled))process.exit(1)'
[[ ! -e "$repo/node_modules" && ! -e "$repo/daemon/node_modules" ]]
echo 'PASS: clean host install and authenticated daemon with no node/npm/bun on PATH.'
