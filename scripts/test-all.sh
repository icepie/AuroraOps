#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_WEB="${RUN_WEB:-1}"
RUN_SERVER="${RUN_SERVER:-1}"

run() {
  local name="$1"
  shift
  echo
  echo "==> ${name}"
  (cd "$1" && shift && "$@")
}

if [ "${RUN_SERVER}" = "1" ]; then
  run "server unit & RBAC integration tests" "${ROOT_DIR}/server" go test -v ./...
  run "server binary build" "${ROOT_DIR}/server" go build -o /tmp/auroraops-server-check ./cmd/server
  rm -f /tmp/auroraops-server-check
fi

if [ "${RUN_WEB}" = "1" ]; then
  run "web build" "${ROOT_DIR}/web" pnpm run build
fi

echo
echo "All enabled checks passed."
