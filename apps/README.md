# Applications

This directory is reserved for independently deployable applications.

- `control-plane/` will contain the Zylos Node Control cloud-side API,
  WebSocket gateway, task broker, and audit adapters.
- `node-agent/` will contain the Go cross-platform Node Agent.

Neither application is implemented or released yet. The current Web Console
integration remains the installable plugin under `../plugins/`.
