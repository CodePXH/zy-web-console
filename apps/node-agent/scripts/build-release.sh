#!/usr/bin/env bash
# Build the supported standalone Agent binaries from a trusted Go toolchain.
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p dist

build() {
  local os="$1" arch="$2" suffix=""
  if [[ "$os" == "windows" ]]; then suffix='.exe'; fi
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags='-s -w' \
    -o "dist/zylos-node-${os}-${arch}${suffix}" ./cmd/zylos-node
}

build darwin amd64
build darwin arm64
build linux amd64
build linux arm64
build windows amd64
build windows arm64
(cd dist && sha256sum zylos-node-* > SHA256SUMS)
