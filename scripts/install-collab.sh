#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -Eeuo pipefail
umask 077

usage() {
  cat <<'USAGE'
用法：bash /path/to/omp-pocket-collab/scripts/install-collab.sh [选项]
  --check             只检查运行时和依赖，不联网安装、不改插件或会话
  --project DIR       OMP 项目目录，默认当前目录
  --relay HTTPS_URL   仅在没有正在运行的 daemon 时使用
  --enable-live       允许当前 Linux 用户下已配对的手机加入以后打开的 TUI
  --view-only         同上，但只读
  --no-resume         完成后不打开 OMP
从 OMP 项目的普通终端运行。若还开着旧 OMP 界面，先正常退出。
不需要 sudo。不改远程中继，不注销已有配对。systemd/自定义 daemon 请通过原服务管理器切换。
USAGE
}
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }
repo="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
project="$PWD"; relay=""; access=""; resume=1; check_only=0
while (($#)); do
  case "$1" in
    --check) check_only=1; shift ;;
    --project) (($# >= 2)) || fail '--project 缺少目录'; project="$2"; shift 2 ;;
    --relay) (($# >= 2)) || fail '--relay 缺少 HTTPS 地址'; relay="$2"; shift 2 ;;
    --enable-live) access=prompt; shift ;;
    --view-only) access=view; shift ;;
    --no-resume) resume=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "未知选项：$1" ;;
  esac
done
[[ "$(uname -s)" == Linux && -r /proc/self/cmdline ]] || fail '此脚本仅支持 Linux / WSL2'
(( EUID != 0 )) || fail '请用平时运行 OMP 的普通账号，不要使用 sudo'
for tool in omp flock; do command -v "$tool" >/dev/null || fail "缺少 $tool"; done
omp_bin="$(type -P omp)"
unset BUN_BE_BUN
source "$repo/scripts/host-runtime.sh"
pocket_find_runtime "$omp_bin"
printf '主机运行时：%s\n' "$POCKET_RUNTIME_LABEL"
if (( check_only )); then
  pocket_js "$repo/daemon/src/server.mjs" --help >/dev/null || fail '当前运行时无法加载 daemon。独立版 OMP / Bun 不需要 npm；旧 Node 路径请先准备 daemon 依赖。'
  printf '检查通过；没有修改插件、daemon 或会话。\n'
  exit 0
fi
project="$(cd -P -- "$project" && pwd)" || fail '找不到 OMP 项目目录'
if (( resume )); then
  [[ -t 0 && -t 1 ]] || fail '打开 OMP 需要交互终端；只安装可加 --no-resume'
  [[ "$project" != "$repo" ]] || fail '请用 --project 指定原 OMP 项目，不要在协作插件仓库里恢复会话'
fi
export POCKET_SETUP_REPO="$repo" POCKET_SETUP_PROJECT="$project" POCKET_SETUP_RELAY="$relay" POCKET_SETUP_OMP="$omp_bin"
pocket_js -e 'const p=require(process.argv[1]); const e=p.omp?.extensions??[]; if (p.name!=="omp-mobile-workspace"||!e.includes("./omp-live-extension/index.mjs")||!e.includes("./daemon/src/omp-extension.mjs")) process.exit(1)' "$repo/package.json" || fail '请从 omp-pocket-collab 仓库根目录下的 scripts/ 运行'
state_dir="$HOME/.omp-mobile"
mkdir -p -- "$state_dir"
[[ -d "$state_dir" && ! -L "$state_dir" && -O "$state_dir" ]] || fail 'daemon 状态目录不归当前用户或是符号链接'
exec 9>"$state_dir/collab-install.lock"
flock -n 9 || fail '另一个迁移脚本正在运行'
daemon_step() {
  pocket_js --input-type=module - "$1" 9>&- <<'NODE'
import { lstatSync, statSync, readFileSync, realpathSync, openSync, closeSync, constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
const mode = process.argv[2], repo = process.env.POCKET_SETUP_REPO;
const server = join(repo, 'daemon/src/server.mjs'), home = join(homedir(), '.omp-mobile');
const file = join(home, 'daemon.json'), project = process.env.POCKET_SETUP_PROJECT;
const relay = process.env.POCKET_SETUP_RELAY;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const refuse = message => { throw new Error(message); };
function state() {
  let stat;
  try { stat = lstatSync(file); } catch(e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) refuse('daemon 状态文件权限不安全；未停止任何进程');
  const s = JSON.parse(readFileSync(file, 'utf8'));
  if (!Number.isSafeInteger(s.pid) || s.pid <= 1) refuse('daemon PID 无效');
  let info;
  try { info = lstatSync('/proc/' + s.pid); } catch (e) { if(e.code === 'ENOENT') return null; throw e; }
  if (info.uid !== process.getuid()) refuse('daemon 不属于当前账号');
  return s;
}
function inspect(s) {
  const argv = readFileSync('/proc/' + s.pid + '/cmdline', 'utf8').split('\0').filter(Boolean);
  const i = argv.findIndex(v => /(?:^|\/)(?:omp-mobile|server\.mjs)$/.test(v));
  if (i < 0 || (/(?:^|\/)server\.mjs$/.test(argv[i]) && !/(^|\/)omp(?:-|_)mobile|(^|\/)omp-pocket|(^|\/)daemon\/src\/server\.mjs$/.test(argv[i]))) refuse('PID 不是可确认的 OMP Mobile daemon，未动它');
  let same = false;
  // Rerun is a no-op only if BOTH the checkout and the runtime match. A daemon
  // started by Node from this checkout must still migrate to embedded Bun.
  try { same = realpathSync(argv[i]) === server && realpathSync('/proc/' + s.pid + '/exe') === realpathSync(process.execPath); } catch {}
  return same;
}
async function status(s) {
  const url = new URL(s.url);
  const tokens = new URL(s.pair).searchParams;
  const token = tokens.get('token');
  if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !token) refuse('原 daemon 状态中的服务地址或令牌无效');
  const response = await fetch(new URL('/status', url), {headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(4000)});
  if (!response.ok) refuse('原 daemon 状态接口不可用');
  const j = await response.json();
  if (j.pid !== s.pid || !Number.isInteger(j.busySessions)) refuse('原 daemon 不支持安全的空闲检测；请先在原 OMP 里用 /mobile stop');
  return j;
}
function managed(pid) {
  const c = readFileSync('/proc/' + pid + '/cgroup', 'utf8');
  return c.split('\n').some(l => /\.service(?:\/[^/]*)?$/.test(l) && !/(?:session-\d+\.scope|\/(?:user@\d+|sshd?|tmux)\.service)$/.test(l));
}
try {
  const old = state();
  let argv, cwd = project;
  if (old) {
    const same = inspect(old);
    const j = await status(old);
    if (!old.relay || !j.relay) refuse('当前 daemon 没开中继；请先让它接上你自己的中继，或正常停止后带 --relay 运行');
    if (relay && relay.replace(/\/$/,'') !== String(old.relay).replace(/\/$/,'')) refuse('运行中的 daemon 使用不同的中继；脚本不会覆盖原配置');
    if (same) { if(mode === 'switch') console.log('协作版 daemon 已运行，无需重启。'); process.exit(0); }
    if (managed(old.pid)) refuse('检测到由服务管理器启动的 daemon；请用原服务管理器更换启动命令，不启动第二个进程');
    if (j.busySessions !== 0) refuse('原 daemon 还有会话在生成，请等结束后重跑；没有停止它');
    if (!Array.isArray(old.argv) || old.argv.some(x=>typeof x !== 'string') || typeof old.cwd !== 'string') refuse('原 daemon 没有记录启动参数；请正常停止后用 --relay 重跑');
    argv = old.argv; cwd = old.cwd;
    if (!statSync(cwd).isDirectory()) refuse('原 daemon 的工作目录不可用');
  } else {
    if (!relay) refuse('没有检测到默认 daemon。首次启动需传 --relay https://你的中继');
    const u = new URL(relay);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/') refuse('--relay 需为不带密码、路径或参数的 HTTPS 地址');
    argv = ['--host','127.0.0.1','--relay',u.origin,'--no-qr','--cwd',project,'--omp',process.env.POCKET_SETUP_OMP];
  }
  if (mode === 'check') process.exit(0);
  const fd = openSync(join(home,'daemon.log'), constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|constants.O_NOFOLLOW, 0o600);
  let child;
  try {
    if (old) {
      // Check again immediately before signaling; never force-kill or touch an OMP TUI.
      if (state()?.pid !== old.pid || !lstatSync('/proc/' + old.pid).isDirectory()) refuse('daemon 在切换过程中已经变化，未发停止命令');
      if ((await status(old)).busySessions !== 0) refuse('刚有新任务开始，未停止 daemon');
      inspect(old);
      process.kill(old.pid,'SIGTERM');
      let gone = false;
      for(let i=0;i<100;i++) {
        try { process.kill(old.pid,0); } catch(e) { if (e.code==='ESRCH') { gone=true; break; } throw e; }
        try { if (/^State:\s+Z/m.test(readFileSync('/proc/'+old.pid+'/status','utf8'))) { gone=true; break; } } catch {}
        await sleep(250);
      }
      if (!gone) refuse('旧 daemon 未按时退出；未启动第二个，也没有发送 SIGKILL');
    }
    child=spawn(process.execPath,[server,...argv],{cwd,detached:true,stdio:['ignore',fd,fd]});
  } finally { closeSync(fd); }
  let ended = false;
  child.on('error',()=>{ended=true;}); child.on('exit',()=>{ended=true;}); child.unref();
  for(let i=0; i<100 && !ended;i++) {
    const next=state();
    if(next?.pid===child.pid) {
      try {
        const j=await status(next);
        if (j.relay) {
          if (j.relay.online) { console.log('协作版 daemon 已启动，且已连上原中继。'); process.exit(0); }
          if (!j.relay.paired || i >= 25) {
            console.log(j.relay.paired
              ? '协作版 daemon 已启动，但没有确认中继在线。可在 OMP 里用 /mobile status 检查。'
              : '协作版 daemon 已启动，但没有本机配对凭据。请用 /mobile login 登录现有中继。');
            process.exit(0);
          }
        }
      } catch {}
    } else if (next !== null) refuse('检测到另一个 daemon 自动启动；请检查原服务管理器');
    await sleep(300);
  }
  refuse('无法确认新版 daemon 已就绪；请在主机本地查看 ~/.omp-mobile/daemon.log（日志可能含凭据，不要公开）');
} catch (err) {
  // Don't print raw URL, state, or token from system errors.
  console.error(err instanceof TypeError || err instanceof SyntaxError || err?.code ? '无法安全读取、连接或启动 daemon，未确认迁移完成。请在主机检查状态和日志。' : err.message);
  process.exitCode = 1;
}
NODE
}

daemon_step check
if [[ "$POCKET_RUNTIME_KIND" == node ]]; then
  command -v npm >/dev/null || fail '仅独立 Node 路径需要 npm；或使用官方独立版 OMP。'
  # Isolate the two small daemon packages; do not install Expo, RN or app workspaces.
  npm ci --prefix "$repo/daemon" --workspaces=false --omit=dev --ignore-scripts --no-audit --no-fund
fi
pocket_js "$repo/daemon/src/server.mjs" --help >/dev/null || fail 'daemon 无法运行；未停止旧 daemon 或更改插件。'
plugin_list="$("$omp_bin" plugin list --json)"
old_plugins="$(printf '%s' "$plugin_list" | pocket_js --input-type=module -e '
import fs from "node:fs";
const v=JSON.parse(fs.readFileSync(0,"utf8"));
if(!Array.isArray(v.npm)||!Array.isArray(v.marketplace)) throw Error("未知插件列表格式");
for(const p of v.npm) if(p.name==="omp-mobile"&&p.enabled) console.log(p.name);
for(const p of v.marketplace) if(/^omp-mobile@[A-Za-z0-9._-]+$/.test(p.id)) console.log(p.id);
')"
while IFS= read -r old; do
  [[ -z "$old" ]] || "$omp_bin" plugin disable "$old"
done <<< "$old_plugins"
"$omp_bin" plugin link "$repo"
daemon_step switch

if [[ -n "$access" ]]; then
  pocket_js --input-type=module -e '
    import {pathToFileURL} from "node:url";
    const m=await import(pathToFileURL(process.argv[1]).href);
    m.writePolicy(true,process.argv[2]);
  ' "$repo/omp-live-extension/private.mjs" "$access"
  printf '已开启协作（%s）。查看 /mobile-live status；撤销长期授权用 /mobile-live disable。\n' "$access"
else
  printf '没有修改协作授权；首次进入 OMP 后可用 /mobile-live on。\n'
fi
if (( resume )); then
  cd -- "$project"
  exec 9>&-
  exec "$omp_bin" --resume
fi
