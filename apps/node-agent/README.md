# Zylos Node Agent — P0

P0 implements enrollment and authenticated WebSocket heartbeats only. It does
not execute commands, access files, or expose MCP tools.

## Requirements

- Node.js 22 or later on the managed device.
- A publicly reachable Zylos Web Console HTTPS URL (or HTTP only for local
  development).
- A one-time enrollment code created by a Zylos administrator.

## Install and run

Copy the `apps/node-agent` directory to the target machine, then run:

```bash
node bin/zylos-node.mjs enroll \
  --server https://zylos.example \
  --code '<one-time-enrollment-code>' \
  --name 'MacBook-PXH'
node bin/zylos-node.mjs run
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
