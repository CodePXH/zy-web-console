# Zylos Console Customizations

## Version branches

- `develop/zylos-1.1.3`: development for Zylos 1.1.3 and later. New features and compatibility work target this branch, including conversation model selection, localized reasoning levels, and themed controls.
- `master`: maintenance and development for Zylos versions earlier than 1.0.0. Created from the existing `main` history; newer Core changes must not be merged here wholesale.
- `main`: retained unchanged as the existing repository line. It is not the target for new 1.1.3+ work.

Create feature branches from the matching version branch and target pull requests to that same branch. Backport fixes individually only after checking compatibility. Zylos 1.0.0 through 1.1.2 is not assigned a development line by this policy.


An upgrade-safe Zylos plugin marketplace for Web Console customizations and
isolated project workspaces. The repository is organized as a monorepo so the
existing installable plugin can stay stable while future control-plane and
cross-platform node-agent components are added with clear boundaries.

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

The plugin now also includes **Zylos Node Control P0**: administrator-created
one-time enrollment codes, authenticated node heartbeats, online status, and
revocation for macOS, Linux, and Windows devices. P0 deliberately has no
remote-command, file, process, or MCP execution capability. See
[Node Control P0](docs/NODE-CONTROL-P0.md).

P1.1 diagnostics are documented in [NODE-CONTROL-P1.1](docs/NODE-CONTROL-P1.1.md).
P1.2 diagnostic commands are documented in [NODE-CONTROL-P1.2](docs/NODE-CONTROL-P1.2.md).
P1.3 sandboxed file operations are documented in [NODE-CONTROL-P1.3](docs/NODE-CONTROL-P1.3.md).
P1.4 MCP integration is documented in [NODE-CONTROL-P1.4](docs/NODE-CONTROL-P1.4.md).

The complete Node Control roadmap and progress tracker is [NODE-CONTROL-PROJECT.md](docs/NODE-CONTROL-PROJECT.md).

## Install the existing Web Console plugin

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
the following from the cloned repository. The marketplace and plugin entry
must remain at their current paths; do not copy just the `overrides/` folder.

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console
codex plugin marketplace add "$PWD"  # only needed the first time on this machine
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
changed files under the plugin directory. Do not delete or move the clone while
the plugin is installed: Codex uses it as the marketplace source.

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

```text
.
├── plugins/zylos-project-workspaces/  # installable plugin; stable marketplace path
│   ├── baseline/                       # upstream Zylos Core snapshots
│   ├── overrides/                      # maintained customizations
│   ├── scripts/                        # three-way apply and verification
│   └── skills/                         # Codex maintenance guidance
├── apps/                               # independently deployable applications
│   ├── control-plane/                  # reserved for Zylos Node Control server
│   └── node-agent/                     # Go cross-platform P0 Agent source and release tooling
├── packages/                           # reusable protocol, policy, UI, i18n, audit modules
├── schemas/                            # versioned API, task and policy contracts
├── deploy/                             # future service/install packaging assets
├── docs/                               # architecture and bilingual installation guidance
└── .agents/plugins/marketplace.json    # Codex marketplace entry
```

`plugins/zylos-project-workspaces/` intentionally remains in `plugins/`: it is
the path advertised by the marketplace and is the supported installation entry
for existing users. `apps/node-agent/` provides the P0 Go Agent for secure
enrollment and heartbeats only; it cannot run commands or access files.

See [the architecture map](docs/architecture.md),
[installation guide](docs/INSTALL.md), and
[Chinese installation guide](docs/INSTALL.zh-CN.md) for the maintained source
of truth.

No runtime database, upload, session, environment, SSH, or API credential is
included in this repository.

## Restricted user development

The `restricted` role separates user memory and conversation context and runs
shell commands in a Linux namespace sandbox. See [Restricted users](docs/RESTRICTED-USERS.md)
for configuration, boundaries, verification, and rollout requirements.
