# SPDX-License-Identifier: Apache-2.0
# Source from bash. BUN_BE_BUN belongs only on JavaScript invocations: never
# export it to a real "omp plugin …" or "omp --resume" command.
pocket_find_runtime() {
  local omp="${1:-}" candidate info magic
  local probe='if(typeof Bun!=="undefined" && typeof fetch==="function" && typeof AbortSignal.timeout==="function" && typeof require("ws").WebSocketServer==="function") process.stdout.write("pocket-bun:"+Bun.version)'
  # Don't pass -e to npm/shell OMP launchers: it might get interpreted as an
  # OMP argument instead of a runtime argument. An installation from source
  # normally has the standalone bun binary on PATH instead.
  if [[ -n "$omp" && -f "$omp" && -x "$omp" ]]; then
    magic="$(LC_ALL=C od -An -tx1 -N4 "$omp" | tr -d '[:space:]')"
    case "$magic" in
      7f454c46|cffaedfe|feedfacf|cafebabe|bebafeca)
        if info="$(BUN_BE_BUN=1 "$omp" --no-install -e "$probe" </dev/null 2>/dev/null)" && [[ "$info" == pocket-bun:* ]]; then
          POCKET_RUNTIME_KIND=embedded; POCKET_RUNTIME_BIN="$omp"; POCKET_RUNTIME_LABEL="OMP 内置 Bun ${info#pocket-bun:}"; return 0
        fi ;;
    esac
  fi
  if candidate="$(type -P bun)" && info="$("$candidate" --no-install -e "$probe" </dev/null 2>/dev/null)" && [[ "$info" == pocket-bun:* ]]; then
    POCKET_RUNTIME_KIND=bun; POCKET_RUNTIME_BIN="$candidate"; POCKET_RUNTIME_LABEL="Bun ${info#pocket-bun:}"; return 0
  fi
  # Compatibility for installations that already used standalone Node.
  if candidate="$(type -P node)" && info="$("$candidate" -p 'const [m,n]=process.versions.node.split(".").map(Number); m>22||(m===22&&n>=19)?process.version:""' </dev/null 2>/dev/null)" && [[ "$info" == v* ]]; then
    POCKET_RUNTIME_KIND=node; POCKET_RUNTIME_BIN="$candidate"; POCKET_RUNTIME_LABEL="Node $info"; return 0
  fi
  printf '%s\n' '没有找到可用的 OMP 内置 Bun。请使用官方独立版 omp，或提供已有的 bun。无需升级系统 Node。' >&2; return 1
}
pocket_js() {
  case "$POCKET_RUNTIME_KIND" in
    embedded) BUN_BE_BUN=1 "$POCKET_RUNTIME_BIN" --no-install "$@" ;;
    bun) "$POCKET_RUNTIME_BIN" --no-install "$@" ;;
    node) "$POCKET_RUNTIME_BIN" "$@" ;;
    *) return 1 ;;
  esac
}
