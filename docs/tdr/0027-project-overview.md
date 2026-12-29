# TDR 0027 — Project intelligence: the project overview

Status: Accepted (2026-12-11)

## Context

Phase 5 · M22 (spec Phase 5: "Advanced project intelligence"). A project's work was spread over
the Activity Center, Workflows, Knowledge and Usage. The owner had no single answer to "what
needs me in this project, and how is it going?"

## Decision

**One overview per project, counted from existing records.** `GET /api/v1/projects/:id/overview`
returns:

- **Needs your attention** (at most 12): pending, unexpired approvals; agent runs that failed in
  the last 7 days; workflows whose latest run this week failed or was interrupted (a later success
  clears it); and note folders whose sync failed, was partial, or is over 7 days old. Each item
  links to where it is handled.
- **Work:** runs and plans in progress, agent runs succeeded and failed, workflow runs and their
  failures, all over 7 days.
- **Knowledge:** linked folders, repositories, indexed notes, last sync.
- **AI costs this month** (the budget period, UTC), from usage records: chats (with a
  conversation), agents (with a run), and the rest (planning, reviews, writing workflows). Running
  workflows costs no AI.

**No AI is used to build it**, so it is free, instant, reproducible and never invents a status. A
written AI briefing can be added later on top of these facts.

It refreshes with the live updates (its query sits under the runs key) and every 30 s.

## Consequences

- The thresholds (7 days, 12 items) are fixed for now. They can become settings if needed.
- Costs that are not tied to the project (for example chats outside it) are not counted here;
  the Usage card shows them.
