# Zylos Node Control P1.4

P1.4 exposes the existing controlled node operations through an authenticated
MCP-compatible JSON-RPC endpoint: `POST /api/mcp`.

## Tools

- `tools/list` advertises `zylos_node_command`, `zylos_node_file_list`,
  `zylos_node_file_read`, and `zylos_node_file_write`.
- `tools/call` requires an administrator session and a `node_id`.
- Command execution uses the P1.2 allowlist only.
- File tools use the P1.3 sandbox and 1 MiB/path limits.

The endpoint is intentionally not an unauthenticated MCP server: it uses the
Web Console administrator session, preserves node ownership/audit checks, and
returns JSON-RPC errors for offline nodes, invalid commands, and unsafe paths.
It does not expose arbitrary shell, unrestricted filesystem access, or MCP
tools to ordinary users.
