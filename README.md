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

Prerequisites: Git, Node.js, Codex CLI, Zylos, and the `web-console` and
`comm-bridge` services installed by Zylos.

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console
codex plugin marketplace add "$PWD"
codex plugin add zylos-project-workspaces@zy-web-console
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
pm2 reload web-console c4-dispatcher
```

The overlay targets `~/zylos` by default. For another installation, set
`ZYLOS_DIR` before running the scripts.

```bash
ZYLOS_DIR=/path/to/zylos \
  node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
```

## After a Zylos Core upgrade

Run the same `--check` command. If there are pending files, use `--apply` and
reload the two services. The script combines the upgraded file, its saved Core
baseline, and the local customization with a three-way merge. It stages every
result first; a merge conflict writes no live file and requires an intentional
compatibility update.

## Repository layout

- `.agents/plugins/marketplace.json` — Codex marketplace entry
- `marketplace.json` — compatibility entry for older Codex releases
- `plugins/zylos-project-workspaces/` — installable plugin source
- `baseline/` — Zylos Core source used to derive the customization
- `overrides/` — current local customization

No runtime database, upload, session, environment, SSH, or API credential is
included in this repository.
