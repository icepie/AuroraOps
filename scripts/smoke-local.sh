#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

"${ROOT_DIR}/scripts/smoke-local-server.sh"
"${ROOT_DIR}/scripts/smoke-local-web.sh"

echo "All local smoke checks passed."
