# Control plane

P0 is integrated into the existing Web Console plugin overlay so it can reuse
Zylos authentication, SQLite, audit storage, and the existing HTTP server. It
owns one-time node enrollment, the Node WebSocket gateway, heartbeats, online
state, and revocation. P0 does not execute node shell commands itself.

Later phases can extract task scheduling and richer APIs into this app while
keeping the versioned protocol boundary intact.
