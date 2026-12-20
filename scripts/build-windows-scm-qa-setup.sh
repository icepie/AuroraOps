#!/usr/bin/env bash
# Produces unsigned local QA output; never installs or registers a service.
set -euo pipefail
if [[ $# != 1 ]]; then
    printf 'Usage: %s /absolute/output/directory\n' "$0" >&2
    exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
mkdir -p -- "$1"
out=$(cd -- "$1" && pwd)
build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT
cd "$root/client-go"
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
go build -trimpath -tags='' -o "$build/auroraops-client.exe" ./cmd/auroraops-client
python3 - "$PWD/cmd/auroraops-client/scm-qa-client.exe" "$build/auroraops-client.exe" > "$build/overlay.json" <<'PY'
import json
import sys
json.dump({"Replace": {sys.argv[1]: sys.argv[2]}}, sys.stdout)
PY
go build -trimpath -tags=scmsetupqa -overlay="$build/overlay.json" \
    -o "$out/AuroraOps-SCM-QA-Setup-amd64.exe" ./cmd/auroraops-client
if [[ ${BUILD_WINDOWS_SCM_TESTS:-0} == 1 ]]; then
    go test -c -tags=scmsetupqa -overlay="$build/overlay.json" \
        -o "$out/auroraops-scm-qa.test.exe" ./cmd/auroraops-client
fi
printf 'Wrote %s\n' "$out/AuroraOps-SCM-QA-Setup-amd64.exe"
