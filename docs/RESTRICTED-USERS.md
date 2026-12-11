# Restricted users

This change adds the `restricted` account role alongside `admin` and `user`.
It does not convert existing accounts or grant administrators access to private
restricted conversations through the UI. The account creation selector defaults
to Restricted user; the API still requires an explicit role to select it.

## Execution and data boundary

Restricted requests branch in the common HTTP/WebSocket send handler before C4
or legacy project runners. No restricted input enters the shared agent context.
The trusted Web Console process orchestrates model calls and persists state;
the model can invoke only the restricted shell tool. Model responses cannot
select another user, a reply endpoint, a database, or a host tool.

Data lives under `$ZYLOS_DIR/web-console/restricted/<user UUID>/`:

- `workspace/`: persistent user files, `memory.md`, and imported uploads.
- `private/<conversation UUID>.json`: host-only conversation history and model
  turns. This directory is never mounted in the shell.

All conversations of one restricted user share that user's workspace and memory.
Conversation model history is separate. Projects remain UI organization within
that user space; this release does not claim filesystem isolation between
projects owned by the same user. Calls are serialized per user to protect memory
and attachment imports; different users may run concurrently.

Each tool command runs in fresh Linux user, mount, PID, network, IPC and UTS
namespaces. A minimal chroot exposes shared system tools read-only, the user's
workspace read-write, and fresh temporary/proc/dev mounts. No host HOME, global
memory, C4 database, credentials or other users' directories are mounted.
Capabilities are dropped before the command; `no_new_privs` is set. Network is
disconnected. Wall-clock, output, per-file, per-process memory/CPU and open-file
limits apply. Namespace teardown kills descendants, including detached children;
parent-death propagation handles abrupt orchestrator/helper termination.

This is a Linux kernel isolation boundary, not a VM or physical host boundary.
Shared system binaries/libraries remain readable. Do not place secrets in the
system-tool directories. Aggregate cgroup limits and filesystem quotas are not
implemented, so this release does not claim comprehensive denial-of-service
protection. A shared kernel must be patched and supported.

## Model configuration

The trusted server uses an OpenAI-compatible **Chat Completions** endpoint with
function tools. Configure these values in the instance environment securely:

```
RESTRICTED_BASE_URL=https://your-provider.example/v1
RESTRICTED_MODEL=your-tool-capable-model
RESTRICTED_API_KEY=<configure securely, never commit>
```

Credentials stay in server-side HTTP headers; they are not passed to the model
prompt or shell environment. Redirects are refused. HTTPS is required.
`RESTRICTED_ALLOW_LOOPBACK_HTTP=true` permits an HTTP loopback provider for local
integration tests or an explicitly managed local proxy; it does not permit
arbitrary plaintext remote endpoints.

A Codex ChatGPT login is not automatically reused as an API key. Missing model
configuration rejects restricted sends with `RESTRICTED_ENGINE_UNAVAILABLE`;
there is no fallback to an unrestricted runner. Namespace setup failures never
execute the command outside the sandbox.

Only trusted operator configuration selects the provider. Live provider access
must be verified after configuration; mock-model tests do not prove provider
compatibility or account billing availability.

## UI and API behavior

Create an account with role `restricted` from administrator account management.
Existing roles keep their current execution paths. Restricted users can create
projects/conversations, chat, upload files, and ask the shell to work on their
own files or maintain `memory.md`. Their capability list includes only the
implemented restricted features. They cannot access administrator APIs, global
outbound-media paths, or shared operational status.

HTTP history/polling and WebSocket deliveries both enforce current ownership.
WebSocket sessions are revalidated instead of trusting the original connection
identity forever. Logout/disable/replaced sessions lose message delivery access.
Authorization is rechecked between model/tool steps. A shell already started
may finish within its short deadline, still confined to its original workspace.

Attachments are copied only after checking the upload's user/session ownership.
Imports and memory reads reject symlinks. Generated files remain in the user's
workspace; arbitrary host-path media downloads are intentionally not exposed.

Conversation deletion removes its index and access, retaining private history
until a separately authorized retention cleanup. Workspace files and user memory
persist across project deletion. No destructive old-user migration is included.

## Verification and rollout

From the repository root, use an installed Node 22 runtime and Python 3:

```
node --test tests/restricted-engine.test.mjs
python3 tests/restricted-shell-test.py
node --test tests/restricted-web-console.test.mjs
```

The Web Console integration test stages an isolated fixture, uses the existing
console dependency installation (`WEB_CONSOLE_TEST_DEPENDENCIES` can override its location),
and talks only to a local mock provider. It must never use a production database.

Review the overlay with `scripts/apply-overrides.mjs --check` in the plugin.
Deployment requires resolving any baseline conflicts, preserving local changes,
securely configuring the model, applying the plugin through the normal lifecycle,
and restarting the Web Console. Use synthetic A/B accounts to verify isolation
before creating real restricted accounts. Keep a reversible runtime backup.
Do not hot-convert existing unrestricted users: their historical/shared state
requires a separate migration and revocation plan.
