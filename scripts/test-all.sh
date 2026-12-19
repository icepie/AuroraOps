#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_WEB="${RUN_WEB:-1}"
RUN_SERVER="${RUN_SERVER:-1}"

run() {
  local name="$1"
  shift
  printf '\n==> %s\n' "${name}"
  (cd "$1" && shift && "$@")
}

verify_server() (
  bin_dir="$(mktemp -d "${TMPDIR:-/tmp}/auroraops-server-check.XXXXXX")"
  trap 'rm -f "${bin_dir}/auroraops-server"; rmdir "${bin_dir}"' EXIT
  run "server unit & RBAC integration tests" "${ROOT_DIR}/server" go test -v ./...
  run "server binary build" "${ROOT_DIR}/server" go build -o "${bin_dir}/auroraops-server" ./cmd/server
)

verify_web() (
  run "React unit tests" "${ROOT_DIR}/web" bun run test:web
  run "React TypeScript check" "${ROOT_DIR}/web" bun run typecheck
  run "React production build" "${ROOT_DIR}/web" bun run build
)

pids=()
if [ "${RUN_SERVER}" = "1" ]; then
  verify_server &
  pids+=("$!")
fi
if [ "${RUN_WEB}" = "1" ]; then
  verify_web &
  pids+=("$!")
fi

failed=0
for pid in "${pids[@]}"; do
  wait "${pid}" || failed=1
done
if [ "${failed}" = "1" ]; then
  exit 1
fi

printf '\nAll enabled checks passed.\n'
