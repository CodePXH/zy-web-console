# Applications

This directory is reserved for independently deployable applications.

- `control-plane/` will contain the Zylos Node Control cloud-side API,
  WebSocket gateway, task broker, and audit adapters.
- `node-agent/` contains the Go P0 enrollment/heartbeat Agent. It is delivered
  as a cross-platform binary and is intentionally command-free.

The current Web Console integration remains the installable plugin under
`../plugins/`. P0 server integration is delivered through that plugin overlay.
