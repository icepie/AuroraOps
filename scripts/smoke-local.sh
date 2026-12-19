#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

(cd "${ROOT_DIR}/web" && pnpm run build)
SERVER_STATIC_ADMIN_DIR="${ROOT_DIR}/web/dist" "${ROOT_DIR}/scripts/smoke-local-server.sh"
"${ROOT_DIR}/scripts/smoke-local-web.sh"

echo "All local smoke checks passed."
