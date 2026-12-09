#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Foreground daemon / relay CLI for a source checkout (no npm bin shebang).
set -Eeuo pipefail
repo="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source "$repo/scripts/host-runtime.sh"
unset BUN_BE_BUN
pocket_find_runtime "$(type -P omp || true)"
case "$POCKET_RUNTIME_KIND" in
  embedded) export BUN_BE_BUN=1; exec "$POCKET_RUNTIME_BIN" --no-install "$repo/daemon/src/server.mjs" "$@" ;;
  bun) exec "$POCKET_RUNTIME_BIN" --no-install "$repo/daemon/src/server.mjs" "$@" ;;
  node) exec "$POCKET_RUNTIME_BIN" "$repo/daemon/src/server.mjs" "$@" ;;
esac
