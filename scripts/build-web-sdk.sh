#!/bin/bash
# Builds popgun_ffi.wasm and stages the static browser client in dist/web/.
# Client-only: it never builds or starts a game server.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
readonly REPO_ROOT
readonly TARGET_DIR="${CARGO_TARGET_DIR:-${REPO_ROOT}/target}"
readonly OUT_DIR="${REPO_ROOT}/dist/web"
readonly HTTP_PORT="${POPGUN_HTTP_PORT:-8080}"

usage() {
  printf 'Usage: %s [--serve]\n' "$0" >&2
  exit 2
}

main() {
  local serve="false"
  if [[ "${1:-}" == "--serve" ]]; then
    serve="true"
  elif [[ $# -gt 0 ]]; then
    usage
  fi

  command -v cargo >/dev/null 2>&1 || { printf 'error: cargo not found\n' >&2; exit 1; }
  local libdir
  libdir="$(rustc --print target-libdir --target wasm32-unknown-unknown 2>/dev/null || true)"
  if ! compgen -G "${libdir}/libstd-*.rlib" >/dev/null; then
    printf 'error: missing Rust target (install with: rustup target add wasm32-unknown-unknown)\n' >&2
    exit 1
  fi

  CARGO_PROFILE_RELEASE_OPT_LEVEL=z cargo build \
    --manifest-path "${REPO_ROOT}/Cargo.toml" \
    --locked -p sdk-ffi \
    --target wasm32-unknown-unknown --release \
    --no-default-features --features genre-fps

  mkdir -p "${OUT_DIR}"
  cp "${REPO_ROOT}/examples/web-threejs/index.html" "${REPO_ROOT}/examples/web-threejs/main.js" "${OUT_DIR}/"
  cp "${TARGET_DIR}/wasm32-unknown-unknown/release/popgun_ffi.wasm" "${OUT_DIR}/"
  printf 'Web client staged in %s\n' "${OUT_DIR}"

  if [[ "${serve}" == "true" ]]; then
    command -v python3 >/dev/null 2>&1 || { printf 'error: python3 not found\n' >&2; exit 1; }
    printf 'Open http://localhost:%s/?wt=<YOUR_SERVER_HOST>:<WT_PORT>\n' "${HTTP_PORT}"
    exec python3 -m http.server "${HTTP_PORT}" --bind 127.0.0.1 --directory "${OUT_DIR}"
  fi
}

main "$@"
