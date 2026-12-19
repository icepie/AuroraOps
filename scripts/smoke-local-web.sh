#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_HOST="${WEB_HOST:-127.0.0.1}"
WEB_PORT="${WEB_PORT:-5180}"
RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/auroraops-web-smoke.XXXXXX")"
LOG_FILE="${LOG_FILE:-${RUN_DIR}/vite.log}"

cleanup() {
  if [ -n "${WEB_PID:-}" ]; then
    kill "${WEB_PID}" >/dev/null 2>&1 || true
    wait "${WEB_PID}" >/dev/null 2>&1 || true
  fi
  rm -f "${RUN_DIR}/vite.log" "${RUN_DIR}/index.html"
  rmdir "${RUN_DIR}"
}
trap cleanup EXIT

(cd "${ROOT_DIR}/web" && exec pnpm run dev --host "${WEB_HOST}" --port "${WEB_PORT}" --strictPort) >"${LOG_FILE}" 2>&1 &
WEB_PID="$!"

for _ in $(seq 1 80); do
  if curl -fsS --noproxy "*" --max-time 2 "http://${WEB_HOST}:${WEB_PORT}/" >"${RUN_DIR}/index.html" 2>/dev/null &&
     grep -q 'type="module"' "${RUN_DIR}/index.html"; then
    echo "React dev smoke passed at http://${WEB_HOST}:${WEB_PORT}/"
    exit 0
  fi
  kill -0 "${WEB_PID}" >/dev/null 2>&1 || break
  sleep 0.25
done

echo "React dev server did not serve a Vite module entrypoint. Log:" >&2
sed -n '1,180p' "${LOG_FILE}" >&2
exit 1
