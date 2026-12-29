# Architecture

Status: **Phase 0 — accepted baseline.** Source requirements: [MASTER_PRODUCT_SPEC.md](MASTER_PRODUCT_SPEC.md).
Change this document through a TDR when a decision changes ([tdr/](tdr/)).

## 1. Starting point

The repository was empty at the start of Phase 0 (one README, one spec). There is no legacy
architecture to preserve; everything here is new. See the [repository audit](repository-audit.md).

## 2. Architectural style

A **modular monolith** plus, from Phase 2, a separately deployed **Local Execution Service**.

- One server process (`apps/server`) hosts all application-core modules. Modules are separated by
  folder and by exported service interfaces, not by network boundaries. This satisfies spec §4 and
  §13.1 ("avoid unnecessary microservices") while keeping extraction possible.
- One web client (`apps/web`), a React single-page app. A desktop shell (Tauri or Electron) can wrap
  the same bundle later — decided in a future TDR, not needed for Phase 1.
- Shared code lives in `packages/*`. Packages never import from `apps/*`.

```
┌──────────────────────── apps/web (React SPA) ────────────────────────┐
│ Shell · Sidebar · Command Center · Chats · Projects · Settings       │
└───────────────────────────┬───────── HTTP/JSON + SSE (contracts) ────┘
┌──────────────────── apps/server (modular monolith) ──────────────────┐
│ auth · projects · conversations · ai · usage · secrets · audit ·     │
│ settings · health          [later: tasks, agents, approvals,         │
│                             workflows, knowledge, resources]         │
└──────┬────────────────────────┬─────────────────────┬────────────────┘
 PostgreSQL + pgvector     SecretStore (envelope)   Provider adapters
                                                     (official APIs)
Phase 2+: apps/local-agent ──(outbound, authenticated)──► apps/server
```

## 3. Layers (spec §4) and where they live

| Spec layer          | Phase 1 home                                                    | Later                                               |
| ------------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| A. User Experience  | `apps/web`, `packages/ui`                                       | desktop shell, mobile companion                     |
| B. Application Core | `apps/server/src/modules/*`                                     | —                                                   |
| C. Intelligence     | `packages/ai` (adapters, model registry, router)                | retrieval, agent registry, orchestrator             |
| D. Execution        | —                                                               | `apps/local-agent`, sandbox runner, workflow engine |
| E. Data             | `packages/db` (Postgres/Drizzle), `packages/security` (secrets) | object storage, Obsidian connector                  |
| F. Infrastructure   | `infra/docker-compose.yml`, GitHub Actions                      | IaC, monitoring, backups                            |

## 4. Module rules

1. Each server module owns its tables. Other modules call its **service**, never its tables directly.
2. Every HTTP request and response body is defined as a Zod schema in `packages/contracts`.
   The server validates input with it; the web client uses the inferred types.
3. Authorization is checked in the service layer, never only in the UI and never in a prompt.
4. Side effects that matter (login, secret access, provider calls, permission changes) write an
   `audit_events` row.
5. Anything not implemented is shown in the UI as **Planned** — never a fake working control (Rule 5).

## 5. Data ownership (spec §12.2)

| Data                                                     | Owner                                                           | Notes                                   |
| -------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------- |
| Operational data (users, projects, conversations, usage) | PostgreSQL                                                      | Phase 1                                 |
| Credentials                                              | SecretStore (encrypted rows in Postgres, master key outside DB) | Phase 1                                 |
| Audit history                                            | `audit_events` table                                            | Phase 1; separate store later if needed |
| Durable knowledge                                        | User's Obsidian Vault                                           | Phase 2, read-only first                |
| Source code                                              | Git repositories                                                | Phase 2                                 |
| Binary artifacts                                         | Object storage (S3-compatible)                                  | when needed                             |

## 6. API style

- REST-ish JSON under `/api/v1/*` (health is `/api/health`, unversioned).
- Streaming model output uses **Server-Sent Events** (one-way, proxy-friendly, simple to resume).
- Errors: `{ "error": { "code": string, "message": string } }` with correct HTTP status codes.
- Cookie-based sessions; state-changing requests require a CSRF header (see security model).

## 7. Execution boundaries

Phase 1 executes nothing on the user's machine beyond the server itself. Model calls go to official
provider APIs only. File, Git, terminal, and Obsidian access arrive with the Local Execution Service
in Phase 2, which connects **outbound** to the server and enforces path scopes itself (spec §10).

## 8. Environments

`development` (local Docker Postgres, dev master key), `test` (separate database, ephemeral),
`production` (later). Configuration comes from environment variables validated at startup by
`apps/server/src/config.ts`; the server refuses to start with missing or invalid configuration.
