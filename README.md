# Zylos Console Customizations

An upgrade-safe local plugin for Zylos Web Console customizations and isolated
project workspaces.

中文说明请见 [README.zh-CN.md](README.zh-CN.md)。

It provides project-scoped workspaces and Codex runner sessions, scoped
conversations and attachments, model information in the console header,
attachment rendering fallback, persistent thinking indicators, and unsent
per-conversation drafts. It also includes personal usage monitoring and an
administrator-only user usage audit page; audit records contain operation
metadata only, never message bodies, attachment filenames, passwords, sessions,
or credentials.

All signed-in users can open **Skills & guide** in the console sidebar to see
the installed user-facing capabilities and ready-to-adapt prompt examples.

Administrators also receive an **Operations dashboard** with a 14-day request
and estimated Token trend, per-user ranking, workspace totals, and the existing
activity-monitoring counters. Token values are local text-based estimates, not
provider billing records.

## Install on another machine

This is an integration plugin, not a standalone Zylos distribution. Install it
only on a machine where Zylos is already working and where its `web-console`
and `comm-bridge` services are already installed. You need Git, Node.js,
Codex CLI, and the process manager used by that Zylos deployment (normally
PM2).

Before changing the live Zylos files, confirm the tools and service names:

```bash
git --version
node --version
codex --version
pm2 list
```

Use HTTPS to clone the public repository; no GitHub SSH key is required. Run
the following from the cloned repository:

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console
codex plugin marketplace add "$PWD"
codex plugin add zylos-project-workspaces@zy-web-console

# Read-only compatibility preview. Do not skip this step.
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check

# Apply only after the preview completes without conflicts.
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply

# Replace these names if pm2 list shows different names in your deployment.
pm2 reload web-console c4-dispatcher

# Verify the project, conversation, workspace, attachment and routing bounds.
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

`codex plugin marketplace add` only registers the local clone as a Codex
marketplace; `codex plugin add` installs the plugin. The `--apply` command
modifies the Zylos runtime source files and creates timestamped backups for
changed files under the plugin directory. Do not delete the clone while the
plugin is installed: Codex uses it as the marketplace source.

The overlay targets `~/zylos` by default. For another installation, set
`ZYLOS_DIR` before running the scripts.

```bash
ZYLOS_DIR=/path/to/zylos \
  node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
```

When `ZYLOS_DIR` is set, use the same variable for both `--check` and
`--apply`, then reload the services belonging to that installation.

## First-install and troubleshooting notes

- A successful `--check` prints either `All customizations are applied.` or
  pending files without a conflict. If it reports a conflict, do not run
  `--apply`; keep the service running and resolve the compatibility change
  first.
- If `pm2 reload` reports an unknown process, use the service names displayed
  by `pm2 list`. Non-PM2 deployments must reload their own `web-console` and
  `comm-bridge` services through the local service manager.
- New Codex sessions discover the plugin automatically. Restart an existing
  runner session if it was already running when the plugin was installed.
- This plugin assumes the Zylos Core layout represented by its `baseline/`
  snapshots. Test against a staging Zylos installation before applying it to a
  production system or a substantially different Core version.

## After a Zylos Core upgrade

Run the same `--check` command. If there are pending files, use `--apply` and
reload the two services. The script combines the upgraded file, its saved Core
baseline, and the local customization with a three-way merge. It stages every
result first; a merge conflict writes no live file and requires an intentional
compatibility update.

After every successful Core upgrade, run the verification command again. Keep
the generated timestamped backup until the console and project isolation have
been checked in the upgraded environment.

## Repository layout

- `.agents/plugins/marketplace.json` — Codex marketplace entry
- `marketplace.json` — compatibility entry for older Codex releases
- `plugins/zylos-project-workspaces/` — installable plugin source
- `baseline/` — Zylos Core source used to derive the customization
- `overrides/` — current local customization

No runtime database, upload, session, environment, SSH, or API credential is
included in this repository.
