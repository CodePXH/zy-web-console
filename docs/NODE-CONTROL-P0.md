# Zylos Node Control P0

## Scope

P0 proves the secure connectivity path before any remote execution is added:

- administrator-created, high-entropy, one-time enrollment codes;
- per-node secret stored as a server-side hash only;
- outbound WebSocket connection from the device to Zylos;
- periodic heartbeats, online/offline status, revocation, and audit events;
- an administrator-only **Nodes** view in Zylos Web Console.

P0 intentionally does **not** execute commands, read or write files, upload
artifacts, expose MCP tools, elevate privileges, or run as root/Administrator.

## Server requirements

The target Zylos Web Console must be reachable by the managed device. Use HTTPS
and a reverse proxy for any non-local deployment so the Agent uses WSS. Do not
open inbound ports on managed devices; the Agent initiates the connection.

Install or update the Web Console plugin using [INSTALL.md](INSTALL.md), then
open **Nodes** as an administrator. This P0 UI is admin-only.

## Enroll a device

1. In **Nodes**, create an enrollment code. It is displayed only once and
   expires after 1–60 minutes (15 minutes by default).
2. Download the matching `zylos-node` Go release binary to the managed device.
   The device needs no Node.js, Go, npm, or other runtime. On macOS and Linux,
   make it executable with `chmod 0755 zylos-node`.
3. Run the Agent with the full public Zylos URL:

   ```bash
   ./zylos-node enroll \
     --server https://zylos.example \
     --code '<one-time-code>' \
     --name 'Linux-build-01'
   ./zylos-node run
   ```

   If Zylos is reverse-proxied below `/console`, use
   `https://zylos.example/console` as the server URL.
4. The Nodes view should show the device as **Online** within one heartbeat.

The Agent writes a node-specific secret to an owner-only configuration file and
does not print it after enrollment. `status` and `diagnose` intentionally omit
the secret.

## Revoke a device

Select **Revoke** in the Nodes view. The server marks the node revoked,
terminates its active WebSocket, and rejects future connections using its
credential. Re-enrolling the device requires a new one-time code.

## Operations notes

- P0 heartbeats occur every 30 seconds. A node with no heartbeat for 90 seconds
  is presented as offline.
- The server retains no raw enrollment code or node secret; it stores SHA-256
  hashes.
- Enrollment attempts are rate-limited in memory. Place the public console
  behind normal reverse-proxy rate limiting as well.
- The Node Agent is a Go binary and currently runs in a terminal. Service
  installation is later packaging work, not a reason to grant elevated
  privileges today.
