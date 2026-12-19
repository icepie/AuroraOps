#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/auroraops-server-smoke.XXXXXX")"
SERVER_LOG="${SERVER_LOG:-${RUN_DIR}/server.log}"
SERVER_BIN="${RUN_DIR}/auroraops-server"
SERVER_CFG="${RUN_DIR}/config.json"
SERVER_DB="${RUN_DIR}/smoke.sqlite"
SERVER_HTTP_PORT="${SERVER_HTTP_PORT:-18000}"
SERVER_TCP_PORT="${SERVER_TCP_PORT:-18099}"
SERVER_STATIC_ADMIN_DIR="${SERVER_STATIC_ADMIN_DIR:-}"
SERVER_PID=""

cleanup() {
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" >/dev/null 2>&1 || true
    wait "${SERVER_PID}" >/dev/null 2>&1 || true
  fi
  rm -f "${SERVER_BIN}" "${SERVER_CFG}" "${SERVER_DB}" "${SERVER_DB}-wal" "${SERVER_DB}-shm" "${SERVER_DB}-journal" "${RUN_DIR}/server.log"
  rmdir "${RUN_DIR}"
}
trap cleanup EXIT

if [ -n "${SERVER_STATIC_ADMIN_DIR}" ] && [ ! -f "${SERVER_STATIC_ADMIN_DIR}/index.html" ]; then
  echo "No built React index.html in ${SERVER_STATIC_ADMIN_DIR}; run the web build first." >&2
  exit 1
fi

# JSON is valid YAML. Use the encoder to handle paths containing quotes or spaces.
python3 - "${SERVER_CFG}" "${SERVER_DB}" "${ROOT_DIR}" "${SERVER_HTTP_PORT}" "${SERVER_TCP_PORT}" "${SERVER_STATIC_ADMIN_DIR}" <<'PY'
import json
import pathlib
import secrets
import sys

config, database, root, http, tcp, static = sys.argv[1:]
data = {
    "server": {
        "address": f"127.0.0.1:{http}", "tcpAddress": f"127.0.0.1:{tcp}",
        "mode": "release", "adminPrefix": "/admin",
        "staticAdminDir": str(pathlib.Path(static).resolve()) if static else "",
    },
    "database": {"driver": "sqlite", "dsn": database, "tablePrefix": "hg_"},
    "jwt": {"secret": secrets.token_hex(32), "issuer": "auroraops-smoke", "expireHours": 1},
    "rbac": {"modelPath": str(pathlib.Path(root) / "server/configs/casbin.conf"), "superRoleKey": "super"},
}
with open(config, "x", encoding="utf-8") as handle:
    json.dump(data, handle)
pathlib.Path(config).chmod(0o600)
PY

(cd "${ROOT_DIR}/server" && go build -o "${SERVER_BIN}" ./cmd/server)
(
  # Run only against the temporary SQLite config, even from a production shell.
  unset AURORA_SERVER_ADDR AURORA_DB_DRIVER AURORA_DB_DSN AURORA_JWT_SECRET AURORA_REDIS_ADDR
  unset AURORA_BOOTSTRAP_CREDENTIAL_FILE
  cd "${ROOT_DIR}/server"
  exec "${SERVER_BIN}" -config "${SERVER_CFG}" -migrate
) >"${SERVER_LOG}" 2>&1 &
SERVER_PID="$!"

health="http://127.0.0.1:${SERVER_HTTP_PORT}/healthz"
SERVER_READY=0
for _ in $(seq 1 80); do
  if curl -fsS --noproxy "*" --max-time 2 "${health}" >/dev/null 2>&1 && kill -0 "${SERVER_PID}" >/dev/null 2>&1; then
    SERVER_READY=1
    break
  fi
  kill -0 "${SERVER_PID}" >/dev/null 2>&1 || break
  sleep 0.25
done
if [ "${SERVER_READY}" != "1" ]; then
  echo "Server HTTP did not become ready. Log:" >&2
  cat "${SERVER_LOG}" >&2
  exit 1
fi

python3 - "${SERVER_TCP_PORT}" "${SERVER_HTTP_PORT}" "${SERVER_STATIC_ADMIN_DIR}" <<'PY'
import json
import socket
import sys
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit
from urllib.request import ProxyHandler, build_opener

tcp, http, static = sys.argv[1:]
with socket.create_connection(("127.0.0.1", int(tcp)), timeout=2):
    pass

if static:
    class Entrypoints(HTMLParser):
        def __init__(self):
            super().__init__()
            self.modules = []
            self.legacy = []
            self.styles = []

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if tag == "script" and attrs.get("type") == "module" and "src" in attrs:
                self.modules.append(attrs["src"])
            if tag == "script" and "nomodule" in attrs:
                src = attrs.get("src") or attrs.get("data-src")
                if src:
                    self.legacy.append(src)
            if tag == "link" and attrs.get("rel") == "stylesheet" and "href" in attrs:
                self.styles.append(attrs["href"])

    web = build_opener(ProxyHandler({}))
    base = f"http://127.0.0.1:{http}/"
    entry = Entrypoints()
    with web.open(base, timeout=5) as res:
        assert res.status == 200, "Gin did not serve the React index"
        entry.feed(res.read().decode("utf-8"))
    assert entry.modules and entry.styles, "React index must include module and stylesheet URLs"
    assert entry.legacy, "React index must include a Vite legacy entrypoint"
    for asset in entry.modules + entry.legacy + entry.styles:
        url = urljoin(base, asset)
        assert urlsplit(url).netloc == urlsplit(base).netloc, f"Unexpected external asset: {asset}"
        with web.open(url, timeout=5) as res:
            assert res.status == 200 and res.read(1), f"Asset not served by Gin: {asset}"
    with web.open(urljoin(base, "/admin/site/loginConfig"), timeout=5) as res:
        assert res.status == 200 and json.load(res).get("code") == 0, "Admin API not available"
    print("Built React index, modern and legacy JavaScript, CSS and /admin API served together by Gin.")
PY

echo "Server HTTP smoke passed at ${health}"
echo "Server TCP smoke passed at 127.0.0.1:${SERVER_TCP_PORT}"
