#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_LOG="${SERVER_LOG:-$(mktemp /tmp/auroraops-server.XXXXXX.log)}"
SERVER_BIN="${SERVER_BIN:-$(mktemp /tmp/auroraops-server-bin.XXXXXX)}"
SERVER_CFG="${SERVER_CFG:-$(mktemp /tmp/auroraops-server-cfg.XXXXXX.yaml)}"
SERVER_DB="${SERVER_DB:-$(mktemp /tmp/auroraops-server-db.XXXXXX.sqlite)}"
SERVER_PID=""

cleanup() {
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" >/dev/null 2>&1 || true
    wait "${SERVER_PID}" >/dev/null 2>&1 || true
  fi
  rm -f "${SERVER_BIN}" "${SERVER_CFG}" "${SERVER_DB}"
}
trap cleanup EXIT

cat >"${SERVER_CFG}" <<EOF
server:
  address: "127.0.0.1:18000"
  tcpAddress: "127.0.0.1:18099"
  mode: "release"
  adminPrefix: "/admin"
database:
  driver: "sqlite"
  dsn: "${SERVER_DB}"
  tablePrefix: "hg_"
jwt:
  secret: "smoke-test-secret"
  issuer: "auroraops"
  expireHours: 24
rbac:
  modelPath: "${ROOT_DIR}/server/configs/casbin.conf"
  superRoleKey: "super"
EOF

(cd "${ROOT_DIR}/server" && go build -o "${SERVER_BIN}" ./cmd/server)
(cd "${ROOT_DIR}/server" && "${SERVER_BIN}" -config "${SERVER_CFG}" -migrate >"${SERVER_LOG}" 2>&1) &
SERVER_PID="$!"

SERVER_READY=0
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:18000/healthz" >/dev/null; then
    SERVER_READY=1
    break
  fi
  if ! kill -0 "${SERVER_PID}" >/dev/null 2>&1; then
    echo "Server exited early. Log:" >&2
    cat "${SERVER_LOG}" >&2
    exit 1
  fi
  sleep 0.25
done

if [ "${SERVER_READY}" != "1" ]; then
  echo "Server HTTP did not become ready. Log:" >&2
  cat "${SERVER_LOG}" >&2
  exit 1
fi

python3 - <<'PY'
import socket
with socket.create_connection(("127.0.0.1", 18099), timeout=2.0):
    pass
PY

echo "Server HTTP smoke passed at http://127.0.0.1:18000/healthz"
echo "Server TCP smoke passed at 127.0.0.1:18099"
