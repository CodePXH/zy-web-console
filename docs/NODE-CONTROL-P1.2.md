# Zylos Node Control P1.2

P1.2 adds a deliberately narrow remote diagnostic command path.

## Allowed commands

- `system_info`: hostname, OS, architecture, and Agent version.
- `working_directory`: the Agent process working directory.
- `whoami`: the operating-system account running the Agent.

The API accepts command IDs only; it never accepts a shell string or arbitrary
arguments. Every request requires an administrator session and an online node.
Each task has a 1–30 second timeout, a 32 KiB output limit, cancellation, and
audit events for request, result, and cancellation.

P1.2 does not provide arbitrary command execution, process control, file access,
upload/download, privilege escalation, or MCP execution. Those require a new
security review and separate allowlists.
