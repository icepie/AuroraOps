#!/usr/bin/env bash
# QA build only: do not install, start, or publish packages.
set -euo pipefail

if (( $# < 2 || $# > 3 )); then
  printf 'Usage: %s LOCAL_CARGO_CACHE OUTPUT_DIRECTORY [JOBS]\n' "$0" >&2
  exit 2
fi

image='docker.io/library/rust@sha256:1e4acf0228e68cd94b5ab7a5e0b1ab48963ed55117d0f3b785fc117ee32adef8'
src=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
input_cache=$(realpath -- "$1")
out=$(realpath -m -- "$2")
jobs=${3:-6}
[[ "$jobs" =~ ^[1-9][0-9]*$ && $(uname -m) == x86_64 ]] || {
  echo 'An x86_64 build host and a positive job limit are required.' >&2
  exit 2
}
[[ "$out" != "$src" && "$out" != "$src/"* ]] || {
  echo 'Choose an output directory outside the source checkout.' >&2
  exit 2
}
for path in "$src" "$input_cache" "$out"; do
  [[ "$path" != *','* && "$path" != *$'\n'* ]] || { echo 'Unsupported mount path.' >&2; exit 2; }
done
if ! docker image inspect "$image" >/dev/null 2>&1; then
  printf 'Preload the official image: docker pull --platform linux/amd64 %s\n' "$image" >&2
  exit 2
fi
[[ -d "$input_cache/registry/cache" && -d "$input_cache/registry/index" ]] || {
  echo 'Seed the locked dependency archives/index with cargo fetch --locked before building offline.' >&2
  exit 2
}
mkdir -p "$out/build" "$out/cargo/registry" "$out/packages"
cp -a -- "$input_cache/registry/cache" "$input_cache/registry/index" "$out/cargo/registry/"

docker run --rm --pull never --platform linux/amd64 --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
  --cpus "$jobs" --pids-limit 700 --tmpfs /tmp:rw,exec \
  --mount "type=bind,src=$src,dst=/src,readonly" \
  --mount "type=bind,src=$out/cargo,dst=/cargo" \
  --mount "type=bind,src=$out/build,dst=/build" \
  --env HOME=/build --env CARGO_HOME=/cargo --env CARGO_TARGET_DIR=/build/target \
  --env CARGO_NET_OFFLINE=true --env "QA_JOBS=$jobs" --workdir /src/client-rs "$image" \
  sh -ec '
    cat /etc/os-release
    rustc -Vv
    test "$(getconf GNU_LIBC_VERSION)" = "glibc 2.31"
    cargo build --offline --locked --release --jobs "$QA_JOBS"
    /build/target/release/auroraops-client-rs version | grep "gui_built=true"
    /build/target/release/auroraops-client-rs version | grep "cua_built=true"
    cargo test --offline --locked --release --jobs "$QA_JOBS"
  ' 2>&1 | tee "$out/build.log"

binary="$out/build/target/release/auroraops-client-rs"
readelf --version-info "$binary" > "$out/elf-versions.txt"
readelf -d "$binary" > "$out/elf-dynamic.txt"
(cd "$src" && git rev-parse HEAD) > "$out/source-commit.txt"
sha256sum "$binary" > "$out/elf-sha256.txt"
sha256sum "$src/client-rs/Cargo.lock" > "$out/cargo-lock-sha256.txt"
version=$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$src/client-rs/Cargo.toml" | head -n 1)
for format in deb rpm; do
  python3 "$src/scripts/package-client.py" --format "$format" --edition performance \
    --arch amd64 --version "$version" --require-glibc-max 2.31 \
    --binary "$binary" --out "$out/packages"
done
