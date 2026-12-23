#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${VERSION:-0.2.5}"
OUT_DIR="${OUT_DIR:-$ROOT/dist/packages}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

mkdir -p "$OUT_DIR"

NFPM_BIN="${NFPM_BIN:-$(command -v nfpm || echo "$HOME/go/bin/nfpm")}"
if [[ ! -x "$NFPM_BIN" ]]; then
  echo "nfpm not found; install via: go install github.com/goreleaser/nfpm/v2/cmd/nfpm@latest" >&2
  exit 1
fi

package_binary() {
  local pkg_name="$1"
  local bin_path="$2"
  local bin_name="$3"
  local arch="$4"
  local ver="$5"
  local desc="$6"

  local stage="$WORK_DIR/${pkg_name}-${arch}"
  mkdir -p "$stage/bin" "$stage/tar/${pkg_name}-${ver}-linux-${arch}"
  cp "$bin_path" "$stage/bin/$bin_name"
  chmod 0755 "$stage/bin/$bin_name"
  cp "$bin_path" "$stage/tar/${pkg_name}-${ver}-linux-${arch}/$bin_name"
  chmod 0755 "$stage/tar/${pkg_name}-${ver}-linux-${arch}/$bin_name"

  # 1. .tar.gz
  local tgz_out="$OUT_DIR/${pkg_name}-${ver}-linux-${arch}.tar.gz"
  tar -C "$stage/tar" -czf "$tgz_out" "${pkg_name}-${ver}-linux-${arch}"
  echo "Built $tgz_out"

  # 2. .deb & .rpm via nfpm (includes system-level root service + silent GUI autostart desktop entry)
  cat >"$stage/auroraops-agent.service" <<EOF
[Unit]
Description=AuroraOps Client Service (Root)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/${bin_name} service --state-dir /var/lib/auroraops/state --ipc-addr /run/auroraops-client.sock
ExecStartPost=/bin/sh -c 'for i in 1 2 3 4 5 6; do [ -S /run/auroraops-client.sock ] && chmod 0666 /run/auroraops-client.sock && break; sleep 0.5; done'
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

  cat >"$stage/auroraops-client.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=AuroraOps
GenericName=运维客户端
Comment=AuroraOps 运维客户端
Exec=/usr/local/bin/${bin_name} gui --ipc-addr /run/auroraops-client.sock
Icon=auroraops
Terminal=false
Categories=System;Utility;
StartupNotify=true
EOF

  cat >"$stage/auroraops-client-autostart.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=AuroraOps
Comment=AuroraOps 运维客户端（静默托盘自启）
Exec=/usr/local/bin/${bin_name} gui --ipc-addr /run/auroraops-client.sock --start-hidden
Icon=auroraops
Terminal=false
X-GNOME-Autostart-enabled=true
NoDisplay=false
EOF

  cat >"$stage/preremove.sh" <<EOF
#!/bin/sh
set -e
# DEB passes "remove"/"purge"/"upgrade"; RPM passes \$1=0 (remove) or \$1>=1 (upgrade)
if [ "\$1" = "remove" ] || [ "\$1" = "purge" ] || [ "\$1" = "0" ]; then
  if [ -x "/usr/local/bin/${bin_name}" ]; then
    "/usr/local/bin/${bin_name}" tamper check-uninstall
    "/usr/local/bin/${bin_name}" tamper release-immutable || true
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl stop auroraops-agent.service 2>/dev/null || true
    systemctl disable auroraops-agent.service 2>/dev/null || true
  fi
else
  # Upgrade path: release immutable bit so package manager can replace binaries cleanly
  if [ -x "/usr/local/bin/${bin_name}" ]; then
    "/usr/local/bin/${bin_name}" tamper release-immutable || true
  fi
fi
EOF
  chmod 0755 "$stage/preremove.sh"

  cat >"$stage/postinstall.sh" <<EOF
#!/bin/sh
set -e
if [ -x "/usr/local/bin/${bin_name}" ]; then
  "/usr/local/bin/${bin_name}" tamper apply-immutable || true
fi
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
  systemctl enable --now auroraops-agent.service || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
fi
# Create Desktop shortcuts for existing local users (supports Chinese 桌面 and English Desktop)
for home_dir in /home/*; do
  [ -d "\$home_dir" ] || continue
  user="\$(basename "\$home_dir")"
  for desk in "\$home_dir/桌面" "\$home_dir/Desktop"; do
    if [ -d "\$desk" ]; then
      cp -f /usr/share/applications/auroraops-client.desktop "\$desk/AuroraOps.desktop" || true
      chmod 0755 "\$desk/AuroraOps.desktop" || true
      chown "\$user:\$user" "\$desk/AuroraOps.desktop" 2>/dev/null || true
    fi
  done
done
EOF
  chmod 0755 "$stage/postinstall.sh"

  local nfpm_yaml="$stage/nfpm.yaml"
  cat >"$nfpm_yaml" <<EOF
name: "${pkg_name}"
arch: "${arch}"
platform: "linux"
version: "${ver}"
section: "admin"
priority: "optional"
maintainer: "AuroraOps <ops@auroraops.local>"
description: "${desc}"
contents:
  - src: "${stage}/bin/${bin_name}"
    dst: "/usr/local/bin/${bin_name}"
    file_info:
      mode: 0755
  - src: "${stage}/auroraops-agent.service"
    dst: "/etc/systemd/system/auroraops-agent.service"
    file_info:
      mode: 0644
  - src: "${stage}/auroraops-client.desktop"
    dst: "/usr/share/applications/auroraops-client.desktop"
    file_info:
      mode: 0644
  - src: "${stage}/auroraops-client-autostart.desktop"
    dst: "/etc/xdg/autostart/auroraops-client.desktop"
    file_info:
      mode: 0644
  - src: "${ROOT}/client-rs/assets/brand-color-128.png"
    dst: "/usr/share/icons/hicolor/128x128/apps/auroraops.png"
    file_info:
      mode: 0644
  - src: "${ROOT}/client-rs/assets/brand-color-64.png"
    dst: "/usr/share/icons/hicolor/64x64/apps/auroraops.png"
    file_info:
      mode: 0644
scripts:
  preremove: "${stage}/preremove.sh"
  postinstall: "${stage}/postinstall.sh"
EOF

  "$NFPM_BIN" pkg -f "$nfpm_yaml" -p deb -t "$OUT_DIR/${pkg_name}_${ver}_linux_${arch}.deb"
  "$NFPM_BIN" pkg -f "$nfpm_yaml" -p rpm -t "$OUT_DIR/${pkg_name}-${ver}-1.${arch}.rpm"
}

echo "=== Building client-go (linux/amd64, CGO_ENABLED=1 with go.264) ==="
(
  cd "$ROOT/client-go"
  CGO_ENABLED=1 GOOS=linux GOARCH=amd64 go build -o "$WORK_DIR/auroraops-client-amd64" ./cmd/auroraops-client
)
package_binary "auroraops-client-go" "$WORK_DIR/auroraops-client-amd64" "auroraops-client" "amd64" "$VERSION" "AuroraOps Go lightweight operations client with go.264"

echo "=== Building client-go (linux/arm64) ==="
(
  cd "$ROOT/client-go"
  if command -v aarch64-linux-gnu-gcc >/dev/null 2>&1; then
    CGO_ENABLED=1 CC=aarch64-linux-gnu-gcc GOOS=linux GOARCH=arm64 go build -o "$WORK_DIR/auroraops-client-arm64" ./cmd/auroraops-client || \
      CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o "$WORK_DIR/auroraops-client-arm64" ./cmd/auroraops-client
  else
    CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o "$WORK_DIR/auroraops-client-arm64" ./cmd/auroraops-client
  fi
)
package_binary "auroraops-client-go" "$WORK_DIR/auroraops-client-arm64" "auroraops-client" "arm64" "$VERSION" "AuroraOps Go lightweight operations client"

if [[ -x "$ROOT/client-rs/target/release/auroraops-client-rs" ]]; then
  echo "=== Packaging client-rs (linux/amd64) ==="
  package_binary "auroraops-client-rs" "$ROOT/client-rs/target/release/auroraops-client-rs" "auroraops-client-rs" "amd64" "$VERSION" "AuroraOps Rust high-performance operations client"
fi

if [[ -x "$ROOT/client-rs/target/aarch64-unknown-linux-gnu/release/auroraops-client-rs" ]]; then
  echo "=== Packaging client-rs (linux/arm64) ==="
  package_binary "auroraops-client-rs" "$ROOT/client-rs/target/aarch64-unknown-linux-gnu/release/auroraops-client-rs" "auroraops-client-rs" "arm64" "$VERSION" "AuroraOps Rust high-performance operations client"
fi

ls -lh "$OUT_DIR"
