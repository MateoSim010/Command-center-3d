# TDR 0045 — Self-hosting with Docker Compose

Status: Accepted (2026-12-23)

## Context

Spec §27 Phase 6 asks for self-hosted deployment, and §13 for infrastructure that can be
reproduced, updated with care and rolled back. Until now the Command Center ran on the owner's
computer (`pnpm local:start`), with PostgreSQL in Docker. An owner who wants it always on, on a
home server or a VPS, had no supported way. The agent and voice satellite already connect out to
the server over HTTP(S) and WebSockets, so the server can live elsewhere.

## Decision

**One image, one Compose file.** `infra/Dockerfile` builds the server and the web app into one
image. It runs as the unprivileged `node` user, with a health check on `/api/health`.
`infra/selfhost/compose.yml` runs it with PostgreSQL (pgvector) and named volumes for the data
and the backups. `node scripts/selfhost.mjs init` writes `infra/selfhost/.env` with a new master
key and database password. It never overwrites an existing file.

**Closed by default.** The database publishes no port. The server listens on 127.0.0.1 of the
host only. Reaching it from elsewhere goes through the optional `https` profile: Caddy obtains
and renews a certificate for `ACC_DOMAIN`. Then `TRUST_PROXY=true` makes the server take client
addresses from the proxy, so sign-in limits apply per visitor. Sign-in cookies are marked
Secure because the origin is https (existing rule).

**Migrations are a step the owner takes.** The image never migrates on start (spec §13.6: database
migrations need approval). The entry point offers `serve`, `migrate` and `backup …`. The update
steps in `infra/selfhost/README.md` are: back up, build, migrate, start. Rolling back means
building the previous version and restoring the backup (TDR 0043).

**Tested in CI.** A `selfhost` job builds the image and starts the stack. It migrates, checks
the health endpoint and the web app, creates the owner account, and waits until a backup inside
the container passes its restore check.

## Alternatives considered

- **Kubernetes / Helm:** far more than one owner needs. Compose runs on any server with Docker.
- **Migrate on start:** convenient, but it changes the database without the owner's step, and an
  update that fails halfway leaves no clean way back.
- **A published image on a registry:** easier updates, but it needs a release process and
  signing. For now the image is built from the checked-out source, so the owner runs exactly
  the code they see.

## Consequences

- The Command Center can run always-on, reachable over HTTPS, with daily checked backups in a
  volume.
- Local AI (Ollama) must be reachable from the server; on another machine, enter its address in
  Settings. Folder, desktop and MCP tools stay on the owner's computers through the agent.
- The image carries development dependencies (tsx runs the TypeScript). It is larger than it
  could be; a compiled build can shrink it later.
