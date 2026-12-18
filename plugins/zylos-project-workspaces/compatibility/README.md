# Zylos Console compatibility layer

This plugin owns all locally developed Zylos console behavior:

- project-scoped workspaces and Codex runner sessions;
- project and conversation ownership checks in the Web Console;
- restricted-user routing, private model histories, and Linux sandboxed shell;
- configured-model display, attachment preview fallback, persistent thinking state,
  per-conversation unsent message drafts, personal usage monitoring, and
  administrator-only user usage auditing;
- an all-user Skills & guide page that lists currently installed capabilities,
  explains their use, and hides administrator-only operations from regular users.

Usage auditing records only operation metadata (event type, timestamp, resource
IDs, attachment size/kind, and message/attachment counts). It never stores a
message body, attachment filename, password, session token, or credential.
Personal usage APIs are scoped to the authenticated user; the aggregate audit
API requires the administrator role on the server.

The Web Console and C4 bridge remain Zylos-managed runtime sources. This plugin
keeps a versioned baseline plus the local customization for each touched source.
After a Core upgrade, `apply-overrides.mjs` uses a three-way merge to replay the
customization onto the upgraded source. It never writes any source when a merge
conflicts.

## Upgrade workflow

```bash
node /home/zylos-cm/plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node /home/zylos-cm/plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
pm2 reload web-console
```

`--check` is read-only. `--apply` creates a timestamped backup of only the
touched runtime files before writing. Review and resolve any reported conflict,
then run the command again. Do not copy older snapshots over a new Core version.

Run the read-only verifier after applying the overlay or updating either component:

```bash
/home/zylos-cm/.nvm/versions/node/v22.22.3/bin/node \
  /home/zylos-cm/plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

It validates project ownership, conversation ownership, workspace bindings,
running project session directories, project-route selection, attachment
scoping, and the absolute Node reply path. It does not read C4 message
content. If it fails after an upgrade, do not restart or migrate project data;
repair the compatibility break first and rerun the verifier.

The modular Core session-group router is upstream-owned. The legacy dispatcher
snapshots are historical and are no longer applied. Unrestricted accounts keep
the installed Core routing behavior; they are not covered by restricted-user
context isolation. Web Console overlays retain live node-context and bind-address
fixes. Restricted model configuration is required before restricted chat works;
missing configuration fails closed. See docs/RESTRICTED-USERS.md in the repository.
