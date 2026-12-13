# Source only in interactive Bash after opting in to Pocket sharing.
[[ $- == *i* ]] || return 0
omp-private() { command omp "$@"; }
omp() {
  if [[ ! -t 0 || ! -t 1 || ${OMP_POCKET_PRIVATE:-0} == 1 ]]; then
    command omp "$@"
    return $?
  fi
  case "$#:${1-}" in
    0:) ;;
    1:-c|1:--continue) set -- --continue ;;
    2:--model) ;;
    *) command omp "$@"; return $? ;;
  esac
  local launcher="$HOME/.omp/plugins/node_modules/omp-pocket/omp-pocket-plugin/auto-launch.mjs"
  if [[ ! -f "$launcher" ]]; then
    printf '%s\n' 'Pocket launcher unavailable. Use omp-private for a local session.' >&2
    return 1
  fi
  BUN_BE_BUN=1 command omp --no-env-file --no-install "$launcher" "$@"
}
