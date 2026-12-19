#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
project="auroraops-storage-smoke-$(openssl rand -hex 5)"
export AURORA_JWT_SECRET="$(openssl rand -hex 32)"
export RUSTFS_ROOT_ACCESS_KEY="qatest-root"
export RUSTFS_ROOT_SECRET_KEY="$(openssl rand -hex 32)"
export AURORA_STORAGE_ACCESS_KEY="qatest-auroraops"
export AURORA_STORAGE_SECRET_KEY="$(openssl rand -hex 32)"
export AURORA_STORAGE_BUCKET="auroraops-smoke"
export AURORA_STORAGE_REGION="us-east-1"
export AURORA_STORAGE_KEY_PREFIX="qa/prefix"
compose=(docker compose -p "$project" -f compose.yaml -f compose.rustfs.yaml)
cleanup() {
    local status=$?
    if (( status != 0 )); then "${compose[@]}" logs --tail 20 rustfs >&2 || true; fi
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" up -d --no-build rustfs
timeout 95 "${compose[@]}" run --rm --no-deps storage-init
test -z "$(docker port "$("${compose[@]}" ps -q rustfs)")"
probe() {
  "${compose[@]}" run --rm --no-deps --entrypoint /bin/sh storage-init -s "$@" <<'PROBE'
set -eu
host="$S3_INIT_ENDPOINT"
object="$host/$AURORA_STORAGE_BUCKET/$AURORA_STORAGE_KEY_PREFIX/branding/logo/fixture.png"
release="$host/$AURORA_STORAGE_BUCKET/$AURORA_STORAGE_KEY_PREFIX/releases/fixture.deb"
outside="$host/$AURORA_STORAGE_BUCKET/private/fixture.png"
request() {
    curl --noproxy '*' --silent --show-error --max-time 10 \
        --aws-sigv4 "aws:amz:$AURORA_STORAGE_REGION:s3" \
        --user "$AURORA_STORAGE_ACCESS_KEY:$AURORA_STORAGE_SECRET_KEY" "$@"
}
if [ "${1:-}" = first ]; then
    # No object credentials are ever on untrusted networks. All requests here
    # originate inside the disposable Compose project on the private network.
    printf 'auroraops-storage-smoke\n' > /tmp/ao-fixture
    request --fail --upload-file /tmp/ao-fixture "$object" >/dev/null
    request --fail --upload-file /tmp/ao-fixture "$release" >/dev/null
    test "$(request -o /dev/null -w '%{http_code}' --upload-file /tmp/ao-fixture "$outside")" = 403
    test "$(request -o /dev/null -w '%{http_code}' "$host/$AURORA_STORAGE_BUCKET")" = 403
    test "$(request -o /dev/null -w '%{http_code}' -X DELETE "$object")" = 403
    test "$(curl --silent --show-error -o /dev/null --max-time 5 -w '%{http_code}' "$object")" = 403
    if curl --silent --max-time 3 -o /dev/null http://rustfs:9001/; then
        printf '%s\n' 'RustFS console unexpectedly accepted a connection.' >&2
        exit 1
    fi
fi
test "$(request --fail "$object")" = auroraops-storage-smoke
test "$(request --fail "$release")" = auroraops-storage-smoke
if [ "${1:-}" != first ]; then
    request --fail -X DELETE "$release" >/dev/null
fi
PROBE
}
probe first
"${compose[@]}" up -d --no-build --force-recreate rustfs
timeout 95 "${compose[@]}" run --rm --no-deps storage-init
probe again
printf '%s\n' 'RustFS storage smoke passed: private network, console disabled, scoped Put/Get, anonymous/out-of-prefix/list/delete denied, initializer rerun, and persistence across container recreation.'
