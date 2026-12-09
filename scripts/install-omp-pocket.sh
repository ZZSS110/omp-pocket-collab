#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# OMP Pocket per-user plugin installer for Linux/WSL. No login, sudo or service changes.
set +x
set -Eeuo pipefail
umask 077
readonly PKG='omp-pocket'
readonly REPO='https://github.com/ZZSS110/omp-pocket-collab'
readonly RELEASE='v0.6.0-beta.5'
readonly NAME='OMP-Pocket-host-plugin-v0.6.0-beta.5.tgz'
readonly EXPECT_SHA='a25683f974450cd5347266ab187b09b23a70627166e65acc19f1ae98179ecb73'
readonly EXPECT_BYTES='518464'
readonly OMP_VERSION='omp/19.4.9'
readonly METHOD='verified-omp-19.4.9-named-file-tgz'
fail(){ printf 'OMP Pocket: %s\n' "$*" >&2; exit 1; }
usage(){ printf '用法：bash %s [--check | --verify-only] [--asset /本机/已下载的插件.tgz]\n' "$(basename "$0")"; }
src=''; check=0
while (($#)); do
  case $1 in
    --check|--verify-only) ((check == 0)) || { usage >&2; exit 2; }; check=1; shift;;
    --asset) (($# >= 2)) && [[ -z $src && -n $2 ]] || { usage >&2; exit 2; }; src=$2; shift 2;;
    --help|-h) usage; exit 0;;
    *) usage >&2; exit 2;;
  esac
done
# Release CI renders these only after testing this method with THIS exact archive.
[[ $METHOD == verified-omp-19.4.9-named-file-tgz &&
   $RELEASE =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ &&
   $NAME =~ ^OMP-Pocket-[A-Za-z0-9._-]+\.tgz$ && ${#NAME} -le 160 &&
   $EXPECT_SHA =~ ^[a-f0-9]{64}$ &&
   $EXPECT_BYTES =~ ^[1-9][0-9]{0,7}$ ]] || fail '安装器没有经过发布验证的固定版本、摘要或安装方式；没有修改本机。'
[[ $(uname -s) == Linux && $EUID != 0 ]] || fail '请在 Linux/WSL 的普通 OMP 用户账户运行，不要用 sudo。'
command -v sha256sum >/dev/null && command -v realpath >/dev/null && command -v stat >/dev/null ||
  fail '需要 Linux coreutils（sha256sum、realpath、stat）。'
[[ ${HOME:-} == /* && $HOME != / ]] || fail 'HOME 不可用。'
home=$(realpath -e -- "$HOME")
[[ -d $home && -O $home ]] || fail 'HOME 不属于当前用户。'
home_mode=$(stat -c '%a' -- "$home"); (( (8#$home_mode & 8#022) == 0 )) ||
  fail 'HOME 可被其他用户写入，已停止。'
# OMP's package-spec validator disallows shell metacharacters; fail before modifying anything.
for invalid in '[' ']' ';' '&' '|' '$' '(' ')' '{' '}' '`' '<' '>' '\' '@'; do
  [[ $home != *"$invalid"* ]] || fail 'HOME 路径含 OMP 安装器不支持的符号。'
done
[[ ! $home =~ [[:cntrl:]] ]] || fail 'HOME 路径含控制字符。'
private_dir(){ # direct descendant of already checked private parent / $HOME
  local d=$1 mode
  [[ ! -L $d ]] || fail '安装缓存路径是软链接，已停止。'
  if [[ ! -e $d ]]; then
    mkdir -m 700 -- "$d" 2>/dev/null || :
  fi
  [[ -d $d && ! -L $d && -O $d ]] || fail '不能创建当前用户的私有缓存目录。'
  mode=$(stat -c '%a' -- "$d"); [[ $mode == 700 ]] || fail '已有缓存权限不是 0700；请先检查，不会自动修改。'
}
cache="$home/.omp-pocket-plugin-assets"
private_dir "$cache"
by_hash="$cache/$EXPECT_SHA"; private_dir "$by_hash"
stable="$by_hash/$NAME"
verify(){
  local f=$1 size digest
  [[ -f $f && ! -L $f ]] || return 1
  size=$(stat -c '%s' -- "$f") || return 1
  [[ $size == "$EXPECT_BYTES" ]] || return 1
  # Use stdin so names containing spaces or quotes never affect parsing.
  digest=$(sha256sum <"$f") || return 1
  [[ ${digest%% *} == "$EXPECT_SHA" ]]
}
tmp=$(mktemp -d -- "$cache/.stage.XXXXXXXX")
cleanup(){ # Only this invocation's own compiler-verified filename, in its own stage; not a service directory.
  if [[ -n ${tmp:-} && ! -L $tmp && -d $tmp ]]; then
    rm -f -- "$tmp/$NAME"; rmdir -- "$tmp" 2>/dev/null || :
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -n $src ]]; then
  # Do not ignore a caller's bad --asset and download anything else.
  [[ -f $src && ! -L $src ]] || fail '--asset 必须指向本机的普通文件。'
  size=$(stat -c '%s' -- "$src")
  [[ $size == "$EXPECT_BYTES" ]] || fail '本机插件大小与发布记录不符，未安装。'
  cp -- "$src" "$tmp/$NAME"
elif [[ -e $stable || -L $stable ]]; then
  verify "$stable" || fail '已有固定版本缓存未通过完整性检查，不会替换或安装。'
else
  here=$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
  if [[ -e "$here/$NAME" || -L "$here/$NAME" ]]; then
    [[ -f "$here/$NAME" && ! -L "$here/$NAME" ]] || fail '脚本旁的插件不是普通文件。'
    [[ $(stat -c '%s' -- "$here/$NAME") == "$EXPECT_BYTES" ]] || fail '脚本旁的插件大小不符。'
    cp -- "$here/$NAME" "$tmp/$NAME"
  else
    command -v curl >/dev/null || fail '未找到 curl。'
    # Ignore curlrc; no cookies or credentials; HTTPS is required even after redirects.
    curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --connect-timeout 15 --max-time 90 --max-filesize "$EXPECT_BYTES" \
      --output "$tmp/$NAME" -- "$REPO/releases/download/$RELEASE/$NAME" </dev/null ||
      fail '公开插件下载失败，没有安装。'
  fi
fi
if [[ -e "$tmp/$NAME" || -L "$tmp/$NAME" ]]; then
  verify "$tmp/$NAME" || fail '插件 SHA-256 或大小不符，拒绝安装。'
  chmod 600 -- "$tmp/$NAME"
  # Cache links are only within the private dir. Never overwrite older or concurrently staged artifacts.
  if [[ ! -e $stable && ! -L $stable ]]; then
    ln -T -- "$tmp/$NAME" "$stable" 2>/dev/null || :
  fi
fi
verify "$stable" || fail '固定版本未能安全写入缓存，没有运行 OMP 安装。'
[[ -O $stable && $(stat -c '%a' -- "$stable") == 600 ]] || fail '已有缓存的所有者或权限不安全。'
if ((check)); then
  printf '%s\n' "OMP Pocket 插件已通过 SHA-256 校验（$RELEASE）。未运行 OMP，也未启停服务。"
  exit 0
fi
omp=$(type -P omp || true); [[ -n $omp ]] || fail '未找到已安装的独立版 omp。'
omp=$(realpath -e -- "$omp"); [[ -f $omp && -x $omp ]] || fail 'omp 不是可执行文件。'
actual=$(env -u BUN_BE_BUN "$omp" --version </dev/null) || fail '无法运行 omp --version。'
[[ $actual == "$OMP_VERSION" ]] || fail "本版本只验证了 $OMP_VERSION；尚未安装插件或启停服务。"
# Preserve the verified tarball: OMP may refer to this exact path in its Bun lock/config later.
# No npm/system Node, update to latest, or fallback to a different installation source.
env -u BUN_BE_BUN "$omp" plugin install "$PKG@file:$stable" </dev/null ||
  fail 'OMP 未确认安装成功。保留已校验插件，未启停任何服务或改动登录资料。'
# Optional per-user command, not a modification of shell startup files.
put_launcher() (
  set -Eeuo pipefail
  for dir in "$home/.local" "$home/.local/bin"; do
    [[ ! -L $dir ]] || return 1
    if [[ ! -e $dir ]]; then mkdir -m 700 -- "$dir" || return 1; fi
    [[ -d $dir && -O $dir ]] || return 1
    mode=$(stat -c '%a' -- "$dir") || return 1
    (( (8#$mode & 8#022) == 0 )) || return 1
  done
  here="$home/.local/bin/omp-pocket"
  candidate=$(mktemp -- "$home/.local/bin/.omp-pocket.XXXXXXXX") || return 1
  trap 'rm -f -- "$candidate"' EXIT
  cat >"$candidate" <<'OMP_POCKET_OWNER_LAUNCHER'
#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# OMP Pocket owner-local automatic session launcher.
set -Eeuo pipefail
omp=$(type -P omp || true)
if [[ -z $omp ]]; then printf '%s\n' 'OMP Pocket: 没找到 omp。' >&2; exit 1; fi
omp=$(realpath -e -- "$omp")
actual=$(env -u BUN_BE_BUN "$omp" --version </dev/null)
if [[ $actual != omp/19.4.9 ]]; then printf '%s\n' 'OMP Pocket: 需要独立版 OMP 19.4.9。' >&2; exit 1; fi
plugin=$(env -u BUN_BE_BUN "$omp" plugin list --json | BUN_BE_BUN=1 "$omp" --no-install -e '
const v=JSON.parse(await Bun.stdin.text());
const p=v.npm?.filter(x=>x.name==="omp-pocket" && x.enabled===true &&
  typeof x.path==="string" && x.path.startsWith("/") && !/[\u0000-\u001f\u007f]/u.test(x.path));
if(p?.length!==1)process.exit(1);
process.stdout.write(p[0].path);
')
launcher="$plugin/omp-pocket-plugin/auto-launch.mjs"
if [[ ! -f $launcher || ! -O $launcher ]]; then printf '%s\n' 'OMP Pocket: 当前未安装支持自动协作的主机插件。' >&2; exit 1; fi
if (($#)); then
  exec env BUN_BE_BUN=1 "$omp" --no-install "$launcher" -- "$@"
else
  exec env BUN_BE_BUN=1 "$omp" --no-install "$launcher"
fi
OMP_POCKET_OWNER_LAUNCHER
  chmod 700 -- "$candidate" || return 1
  if [[ -e $here || -L $here ]]; then
    [[ -f $here && ! -L $here && -O $here && -x $here ]] && cmp -s -- "$candidate" "$here"
    return $?
  fi
  ln -T -- "$candidate" "$here"
)
if put_launcher; then
  printf '%s\n' 'OMP Pocket 插件已安装。重新打开 OMP，运行 /pocket auto on 选择手机；新会话在终端用 ~/.local/bin/omp-pocket 启动。'
else
  printf '%s\n' 'OMP Pocket 插件已安装。未覆盖已有启动器；在 OMP 运行 /pocket auto launch 可查看启动命令。'
fi
