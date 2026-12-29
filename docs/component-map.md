# Component Map

Status legend: ✅ built · 🚧 in progress · 📋 planned (phase) · ❄️ deferred (re-plan after Phase 2)

## Repository layout

```
apps/
  web/              React + Vite SPA                                 ✅ Phase 1
  server/           Fastify modular monolith                         ✅ Phase 1
  agent/            Local agent: folders, Git, allowed tasks          🚧 Phase 2 · M6–M9 ✅
packages/
  contracts/        Zod schemas + inferred API types                 ✅ Phase 0
  db/               Drizzle schema, SQL migrations, client           ✅ Phase 0
  ai/               ProviderAdapter, Anthropic, model registry, router ✅
  security/         Password hashing, session tokens, envelope encryption ✅
  ui/               Shared components (in apps/web for now, TDR 0007) 📋
docs/               Architecture, TDRs, roadmap
infra/              docker-compose (Postgres + pgvector)             ✅ Phase 0
```

## Server modules (`apps/server/src/modules/`)

| Module                   | Responsibility                                   | Owns tables                            | Phase     |
| ------------------------ | ------------------------------------------------ | -------------------------------------- | --------- |
| health                   | Liveness/readiness, DB check                     | —                                      | 0         |
| auth ✅                  | First-user registration, login/logout, sessions  | users, sessions                        | 1 · M1    |
| audit ✅                 | Append events; owner log, paging, filters        | audit_events                           | 1 · M1    |
| projects ✅              | Projects, workstreams, archive                   | projects, workstreams                  | 1 · M2    |
| conversations ✅         | Conversations, messages, inbox                   | conversations, messages                | 1 · M2    |
| secrets ✅               | Encrypt/decrypt credentials                      | secrets                                | 1 · M3    |
| ai ✅ · chat ✅          | Provider connections, routing; streaming replies | provider_connections                   | 1 · M3/M4 |
| usage ✅                 | Token/cost records, budgets, hard limits         | usage_records, budgets                 | 1 · M4    |
| settings ✅              | User preferences (theme, language)               | user_settings                          | 1 · M5    |
| devices ✅               | Pairing, agent connections, relayed file access  | devices, device_pairing_codes          | 2 · M6    |
| knowledge ✅             | Linked resources, sync, search, notes with links | project_resources, knowledge_documents | 2 · M7    |
| git ✅                   | Git reads, approvals, approved writes and tasks  | approvals                              | 2 · M9    |
| tasks, agents, decisions | Orchestration and governance (risk tiers)        | …                                      | 3         |
| workflows                | Workflow Studio + engine                         | …                                      | 4         |

## Web areas (sidebar, spec §5.2)

| Area                                                | Phase 1 status                     |
| --------------------------------------------------- | ---------------------------------- |
| Command Center                                      | ✅ M1 landing; replies M3          |
| Chats                                               | ✅ M2 history, M3 streamed replies |
| Projects                                            | ✅ M2                              |
| Settings                                            | ✅ M3 providers; M5 preferences    |
| Activity Center, Knowledge, Workflows, Integrations | Visible, labelled **Planned**      |
