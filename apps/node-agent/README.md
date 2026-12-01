# Zylos Node Agent — P1.1

P1.3 implements enrollment, authenticated WebSocket heartbeats, capability
reporting, connection diagnostics, three read-only diagnostic commands, and
sandboxed file list/read/write operations. It rejects arbitrary shell input,
path traversal, and does not expose MCP tools.

Release changes and upgrade guidance are tracked in
[CHANGELOG.md](CHANGELOG.md).

## Delivery and requirements

The Agent is a Go program. Users install a platform-specific `zylos-node`
binary; they do **not** need Node.js, Go, npm, or any runtime dependency on
the managed device.

- A publicly reachable Zylos Web Console HTTPS URL (or HTTP only for local
  development).
- A one-time enrollment code created by a Zylos administrator.

Release binaries are built for macOS (Apple Silicon and Intel), Linux (x64 and
ARM64), and Windows (x64 and ARM64). Source builds require Go 1.22 or later.

## Install and run

Download the binary matching the target platform, make it executable on macOS
or Linux, then run:

```bash
./zylos-node enroll \
  --server https://zylos.example \
  --code '<one-time-enrollment-code>' \
  --name 'MacBook-PXH' \
  --root "$HOME/zylos-node-workspace"
./zylos-node run
```

The enrollment code is exchanged once for a node-specific secret. The agent
stores that secret locally in an owner-only configuration file, and never
prints it after enrollment. Use `status` or `diagnose` to inspect non-secret
configuration.

For a reverse proxy mounted below `/console`, use the full base URL, for
example `https://zylos.example/console`.

## Service installation

Service manager units are intentionally deferred until the Agent protocol and
release packaging stabilize. P0 should first be run in a terminal and verified
in the administrator Nodes view. Do not run the Agent as root/Administrator.

## Build a release binary

The repository includes the source and pinned module checksums. From this
directory, use Go's cross compiler. For example:

```bash
go build -trimpath -ldflags='-s -w' -o dist/zylos-node-linux-amd64 ./cmd/zylos-node
GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags='-s -w' -o dist/zylos-node-darwin-arm64 ./cmd/zylos-node
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o dist/zylos-node-windows-amd64.exe ./cmd/zylos-node
```

For all supported target archives and a `SHA256SUMS` manifest, run
`VERSION=v0.1.1-p1.1 bash scripts/build-release.sh`.

Tagged `v*` releases are built and published automatically by GitHub Actions.
Each release uploads six platform/architecture archives and a `SHA256SUMS`
verification manifest.

The installed configuration is stored per user: `~/.config/zylos-node` on
Linux, `~/Library/Application Support/ZylosNode` on macOS, and `%APPDATA%\\ZylosNode`
on Windows. It contains the node credential and must not be copied or shared.
