# Applications

This directory is reserved for independently deployable applications.

- `control-plane/` will contain the Zylos Node Control cloud-side API,
  WebSocket gateway, task broker, and audit adapters.
- `node-agent/` contains the P0 Node.js 22 enrollment/heartbeat Agent; it is
  intentionally command-free. A Go binary remains the planned production
  packaging target.

The current Web Console integration remains the installable plugin under
`../plugins/`. P0 server integration is delivered through that plugin overlay.
