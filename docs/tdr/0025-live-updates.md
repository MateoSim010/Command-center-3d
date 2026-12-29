# TDR 0025 — Live updates and the Live Agent View

Status: Accepted (2026-12-11)

## Context

Phase 5 · M20 (spec Phase 5: "Live Agent View"). Screens learned about progress by polling
every 1–15 seconds. That made work started elsewhere show up late (a schedule, a webhook, another
tab), and there was no single place showing everything that is happening.

## Decision

**The database announces changes.** Triggers on `agent_runs`, `agent_run_events`, `plans`,
`plan_steps`, `reviews`, `approvals` and `workflow_runs` call `pg_notify('acc_live', …)` with only
the owner, the table and the id (migration 0018). Every write path is covered without changing
the services. It also works with more than one server process, and a notice is sent only once
its transaction commits.

**The server streams them per owner.** One listening connection per server (`LiveHub`). Notices
are gathered for 150 ms and de-duplicated, then sent to that owner's open streams at
`GET /api/v1/live` (server-sent events, session-authenticated, with a heartbeat every 25 s and
reconnect after 3 s). Open streams are ended before the server stops.

**Screens refetch what changed.** The app keeps one `EventSource` per tab. Each change refreshes
the queries it affects through the normal API, with its usual checks. A notice never carries
data. Polling stays as the fallback.

**Live Agent View** (`/activity/live`): approvals waiting for the owner, agents at work with their
latest steps, plans in progress and workflow runs that run or wait, with the connection state.

## Consequences

- Updates appear within about 150 ms plus one request, instead of at the next poll.
- Each notice costs one small database message; busy runs are gathered before they reach a
  screen.
- If `LISTEN` fails (for example behind a pooler in transaction mode), screens fall back to
  polling and show "not live".
