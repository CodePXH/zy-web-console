# Repository architecture

## Purpose

This repository is a monorepo for Zylos extensions. It currently ships one
installable Web Console compatibility plugin, including **Zylos Node Control
P0**: one-time node enrollment, authenticated WebSocket heartbeats, online
status, revocation, and audit events. P0 has no command, file, process, or MCP
execution capability.

## Stable installation boundary

`plugins/zylos-project-workspaces/` is the only currently installable product.
Both marketplace manifests reference this exact path. Do not move or rename it
without a marketplace migration and a compatibility release.

The plugin contains baseline snapshots, overrides, and merge/verification
scripts because it integrates with Zylos-managed runtime files. It is not a
standalone replacement for Zylos.

## Monorepo map

```text
plugins/   Installable Codex plugins and their marketplace-compatible sources.
apps/      Deployable applications; each app owns its runtime and release.
packages/  Reusable, dependency-light modules shared by apps and plugins.
schemas/   Versioned contracts shared across process and language boundaries.
deploy/    Service manager, container, installer and release assets.
docs/      Operator, contributor, architecture and security documentation.
```

## Future Node Control boundaries

```text
apps/control-plane     Cloud API, WSS gateway, task broker and audit adapters
apps/node-agent        Go service for macOS, Linux and Windows
packages/protocol      Generated types and protocol helpers
packages/policy        RBAC, policy evaluation and risk classification
packages/ui-kit        Reusable Nodes, Tasks, Audit and approval UI
packages/i18n          Shared English and Chinese translation keys
packages/audit         Event schema, redaction and query helpers
schemas/               JSON Schema source of truth for API/task/policy events
deploy/                systemd, launchd, Windows Service and container assets
```

The control plane and agents must communicate only through versioned schemas;
they must not import each other's runtime source. A task is always bound to a
user, project, node, policy version, expiry and idempotency key.

## Component rules

1. Keep UI rendering out of domain modules. State machines, policy checks,
   redaction and path validation belong in reusable packages with tests.
2. Keep OS-specific implementation below the Go Agent platform adapter.
3. Use JSON Schema as the protocol source of truth; validate all untrusted
   browser and node input at the boundary.
4. Keep backward-compatible plugin installation separate from future Agent
   distribution and release packaging.
5. Never commit runtime databases, uploads, generated backups, credentials,
   API keys, certificates or private keys.

## Versioning and delivery

The plugin, control plane, Agent, and protocol will receive independent
versions. The protocol declares compatibility explicitly; a control plane must
reject an unsupported Agent version with an actionable upgrade message rather
than attempting a partial task.

CI should validate plugin manifests, run Node and Go tests, validate schemas,
cross-compile Agent binaries, and run a simulated Node end-to-end test before a
release. P0 ships a Go Agent for enrollment and heartbeats, compiled into
platform-specific standalone binaries; it has no runtime dependency on Node.js
or Go on the managed device.
