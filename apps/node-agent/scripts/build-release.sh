#!/usr/bin/env bash
# Build the supported standalone Agent binaries from a trusted Go toolchain.
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p dist
VERSION="${VERSION:-dev}"

# Keep a release reproducible: never mix archives or checksums from an older
# version into the current release directory.
rm -rf dist/packages
find dist -maxdepth 1 -type d -name 'zylos-node-*' -exec rm -rf {} +
find dist -maxdepth 1 -type f -name 'zylos-node-*' -delete
rm -f dist/SHA256SUMS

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

mkdir -p dist/packages
for target in darwin-amd64 darwin-arm64 linux-amd64 linux-arm64 windows-amd64 windows-arm64; do
  stage="dist/zylos-node-${VERSION}-${target}"
  mkdir -p "$stage"
  if [[ "$target" == windows-* ]]; then
    cp "dist/zylos-node-${target}.exe" "$stage/zylos-node.exe"
  else
    cp "dist/zylos-node-${target}" "$stage/zylos-node"
  fi
  cp README.md CHANGELOG.md "$stage/"
  tar -C dist -czf "dist/packages/zylos-node-${VERSION}-${target}.tar.gz" "zylos-node-${VERSION}-${target}"
done
(cd dist && sha256sum packages/zylos-node-*.tar.gz > SHA256SUMS)
