# Zylos Node Control P1.1

P1.1 extends the P0 authenticated WebSocket channel with operational
diagnostics without enabling remote execution.

## Included

- Protocol version 2 with backward-compatible acceptance of P0 agents.
- Agent version, platform, architecture, and capability reporting.
- Connection state and reconnect-attempt diagnostics in hello/heartbeat data.
- Server-side connection count, last-connected time, last error, and capability
  persistence in SQLite.
- Audited `node.diagnostic` and `node.task_state` envelopes. They acknowledge
  state only; no command, process, file, or MCP task is executed in P1.1.
- Node details display the reported capabilities and latest connection error.

## Upgrade

Install the P1.1 release package for the target OS, keep the existing node
configuration, and run `zylos-node run`. Re-enrollment is not required.

P1.1 remains intentionally read-only from the cloud side. Command execution
and file access require a separately reviewed P1.2/P1.3 authorization design.
