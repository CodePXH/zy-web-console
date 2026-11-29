# Install the Zylos Web Console plugin

## What this installs

This installs `zylos-project-workspaces`, the current Web Console
customization plugin. It provides project workspace isolation and the console
customizations documented in the repository README. It does **not** install a
remote node agent or any remote-command capability.

## Prerequisites

- A working Zylos installation with `web-console` and `comm-bridge` services.
- Git, Node.js, Codex CLI, and the service manager used by the deployment
  (normally PM2).
- Permission to update that Zylos installation.

Check the local environment first:

```bash
git --version
node --version
codex --version
pm2 list
```

## Install

Clone the public repository with HTTPS, then register the clone as a local
marketplace and install the plugin:

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console
codex plugin marketplace add "$PWD"
codex plugin add zylos-project-workspaces@zy-web-console
```

Keep this clone in place after installation. Codex uses it as the marketplace
source and the compatibility scripts run from it.

## Preview, apply, reload, verify

Always preview first. A merge conflict means stop: do not run `--apply`.

```bash
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
pm2 reload web-console c4-dispatcher
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

The default Zylos location is `~/zylos`. If yours differs, use the same
`ZYLOS_DIR` for the preview, apply, and verification commands:

```bash
export ZYLOS_DIR=/path/to/zylos
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

Reload the actual service names shown by your service manager. For a non-PM2
deployment, use its own restart mechanism for both services.

## Upgrade the plugin or Zylos Core

1. Update the repository clone with `git pull`.
2. Run `--check`.
3. Only if no conflict is reported, run `--apply`.
4. Reload `web-console` and `comm-bridge`.
5. Run the verifier.

`--apply` creates a timestamped backup only for files it changes. Retain that
backup until the console has been verified. Never overwrite a newer Zylos Core
file by manually copying an older override.

## Troubleshooting

- **Unknown PM2 process:** use the names listed by `pm2 list`.
- **Merge conflict:** do not apply; update the compatibility layer for the new
  Zylos Core layout first.
- **Existing Codex session cannot see the skill:** begin a new runner session.
- **Verifier fails:** do not migrate data or restart blindly; restore service
  health and resolve the listed compatibility boundary first.
