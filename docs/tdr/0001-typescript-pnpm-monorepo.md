# TDR 0001 — TypeScript in a pnpm workspace monorepo

Status: Accepted (2026-12-09)

## Context

The platform has a web client, a server, and (later) a local agent and desktop shell that share
types and validation. The repository was empty.

## Decision

- TypeScript in strict mode for all Phase 0–1 code.
- **TypeScript 6.0.x**, not 7.x: typescript-eslint 8.x supports `<6.1`. Revisit when it supports 7.
- pnpm workspaces (`apps/*`, `packages/*`). No Turborepo/Nx until build times justify it.
- Internal packages are consumed as TypeScript source (no build step) via `exports` pointing at
  `src/`; apps compile or bundle them.
- Python is introduced only when a component needs it (likely Phase 2 retrieval), with its own TDR.

## Alternatives

- Polyrepo: too much overhead for one developer.
- Turborepo/Nx now: premature.
- Python backend: splits the type system across the client/server boundary.

## Consequences

One language and one toolchain; shared Zod contracts. Packages must stay free of app imports.
