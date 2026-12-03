# Zylos Node Agent changelog

## v0.1.5-p1.1 — 2026-12-02

- Completes the P1 controlled diagnostics, sandbox file operations and MCP
  compatibility release.
- Corrects the embedded Agent version reported during enrollment and heartbeat.
- Upgrade by replacing the binary and restarting the Agent; the existing
  per-user configuration and node credential remain valid, so re-enrollment is
  not required.

## v0.1.4-p1.4 — 2026-12-01

- Adds MCP-compatible control-plane envelopes for the existing allowlisted
  commands and sandboxed file operations.
- No new unrestricted Agent capability is introduced.

## v0.1.3-p1.3 — 2026-12-01

- Adds sandboxed list/read/write file operations with 1 MiB per-file limits.
- Rejects absolute paths and parent traversal; all operations are audited.

## v0.1.2-p1.2 — 2026-12-01

- Adds three read-only diagnostic commands with timeout, cancellation, and
  output limits.
- Rejects arbitrary shell commands and arguments.

## v0.1.1-p1.1 — 2026-11-30

- Adds protocol v2 capability and runtime connection-state reporting.
- Records reconnect attempts and supports diagnostic/task-state acknowledgements.
- Remains non-executing: no remote commands, processes, files, I/O, or MCP tools.

## v0.1.0-p0 — 2026-11-29

First standalone Go release of Zylos Node Agent P0.

- Replaces the Node.js prototype with native Go binaries for macOS, Linux, and
  Windows; managed devices no longer require Node.js, npm, or Go.
- Preserves the Node Control P0 enrollment, permanent-per-node credential,
  authenticated WebSocket heartbeat, online/offline status, and administrator
  revocation protocol.
- Contains no remote command, process, file, I/O, or MCP execution capability.

### Upgrade notes

- This is the first distributable Go Agent release. Existing Node.js prototype
  installations should be revoked in **Nodes**, then re-enrolled with the
  matching Go binary.
- New deployments should use the Go binary only. Run `zylos-node enroll` once,
  then run `zylos-node run`.
- Verify downloaded files with the published `SHA256SUMS` asset before running
  them. Do not run the Agent as root or Administrator.
## v0.1.6-p1.5-local-session — 2026-12-03

- Store node session messages and task events locally under the node config directory.
- Add cursor-based local history and context-summary WebSocket protocols.
- Sync the node session identifier with the cloud control plane without moving full history to the server.
