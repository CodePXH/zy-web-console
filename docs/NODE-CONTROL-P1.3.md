# Zylos Node Control P1.3

P1.3 adds sandboxed file operations for administrators.

## Sandbox

The Agent uses `~/.config/zylos-node/workspace` by default (the platform
configuration directory on macOS and Windows). Set a different root during
enrollment with `--root /path/to/workspace`. Paths are relative to this root;
absolute paths and `..` traversal are rejected.

## Operations

- `list`: list up to 200 entries in a directory.
- `read`: read a file up to 1 MiB, returned as base64.
- `write`: write base64 content up to 1 MiB; parent directories must already
  exist.

All operations require an administrator session, an online node, and are
audited. Responses are asynchronous task results and can be cancelled. P1.3
does not provide arbitrary shell commands, recursive deletion, uploads outside
the sandbox, privilege escalation, or MCP execution.
