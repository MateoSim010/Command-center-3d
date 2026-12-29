# TDR 0060 — Tasks: one lifecycle for plans and runs

Status: Accepted (2026-12-25)

## Context

Phase 10 makes the Command Center work like a personal AI operating system: Jarvis takes a request,
plans it, hands it to agents, and tells the owner where everything stands. The pieces existed:
the orchestrator's plans (TDR 0019), single agent runs (TDR 0017), merge approvals (TDR 0018) and
reviews (TDR 0020). Each had its own statuses, though, and there was no priority. A plan always
waited for the owner's approval, even when every step only reads. The owner asked for one task
lifecycle (pending → planning → assigned → running → review → completed, plus failed, cancelled
and waiting for approval) with priority and history. They also chose (2026-12-24) that plans
whose steps only read may start by themselves.

## Decision

**A task wraps work; it does not do it.** New table `tasks`, with one row per plan or per agent run
that is not a step of a plan (`kind` plan | run, unique `plan_id` and `run_id`). The plan or run
still does the work, with its own limits, approvals and audit. The task stores the status
worked out from it, plus the agents, result, error, cost so far and priority (low, normal, high,
urgent). `task_events` is the history. Each row is a status change, a change of one plan step, or
`auto_started`. It is stored structured (status, step number, title, agent, step status,
reason), so the page shows it in the owner's language. A second table that duplicated the plan's
and run's own state was not chosen.

**The status is worked out, in one place.** `taskStatusFromRun` and `taskStatusFromPlan`
(contracts, unit-tested) map:

| Plan or run                                                                            | Task                 |
| -------------------------------------------------------------------------------------- | -------------------- |
| plan planning                                                                          | planning             |
| plan draft                                                                             | waiting_for_approval |
| plan running, no step started yet (waiting for a free slot)                            | assigned             |
| plan running, a step running                                                           | running              |
| plan running, a step's changes waiting for the owner's merge                           | waiting_for_approval |
| run running, or its worktree still active                                              | running              |
| run with changes: merge pending                                                        | waiting_for_approval |
| run with changes: merge running, or a self-change being checked against the rule (M53) | review               |
| succeeded (merged, or no changes)                                                      | completed            |
| failed, interrupted, merge failed or expired                                           | failed               |
| stopped, or changes discarded                                                          | cancelled            |

`pending` is the state a task is recorded in before the first look at its plan or run.

**Kept up to date by listening, not by polling.** The agent service tells when a run started
(`onRunStarted`, with `partOfPlan` for steps) and settled. The plan service tells whenever a plan
or one of its steps changed (`onPlanChanged`, also when the read-only rule started it). Git tells
when a merge settled. Each tells the task service, which syncs that one task. Syncs for one task
run one at a time. A change during a sync triggers one more sync afterwards, and a caller can
wait for it, so Cancel returns the task as it is after the cancel. Fast steps can start and end
between two syncs. The history then records the end but not the start; it never invents one.
Events written together get timestamps one millisecond apart, so their order holds.

**Start without approval when every step only reads.** `onlyReads(tools, integrations)`
(contracts) is true for an agent with no tool that changes files, operates the screen or reaches
another application (integrations). When the orchestrator's draft has only such steps and the
owner's setting `auto_start_plans` (user settings, default on, a checkbox under Settings →
Assistant) allows it, the plan starts at once. It is audited as `plan.approve` by actor
`system` with `rule: read_only`, and the task's history says so. Plans with a step that changes
files or uses the screen or other apps wait as before. Each change still goes through its own
merge approval.

**Priority.** It is set when the task is created (`POST /api/v1/tasks`) or later (`PATCH`). When a
run slot frees up, running plans move on one after another, the most urgent task first, so the
slot goes to the work that matters most. Lists show open tasks first, then by priority, then the
newest. A real queue for single runs and scheduled work comes in M56.

**After a restart.** On start-up, plans and runs from before tasks existed get a task (the newest
200 of each). Every task that was not done is synced again. The restart has already marked
interrupted runs and plans, so their tasks follow.

**API.** `GET /api/v1/tasks?status&active&limit`. `POST /api/v1/tasks {description, title?,
projectId, agentId?, repositoryId?, priority}`: with an agent, a run; without, a plan.
`GET/PATCH /api/v1/tasks/:id` and `POST /api/v1/tasks/:id/cancel`. Cancel cancels the plan or
stops the run; a run whose changes wait for the owner is decided on its run page. The `tasks`
table sends live updates (trigger as in migration 0018).

**Screens.** The Activity Center opens with **Tasks**: status, priority (shown when not normal),
plan or run, agents, project, cost and age. A task's page shows its status, a hint when it waits
for the owner, the result, the priority to change, the cost, a link to the plan or run, Cancel,
and the history.

## Consequences

- One place answers "where does this stand?", which the briefing (M59) and the orb (M60) build on.
- Plans of read-only agents no longer stop as drafts by default. Tests and the e2e spec that
  follow the draft flow turn the setting off, and a new spec covers the automatic start.
- Older work gets a task only at start-up, for the newest 200 plans and 200 runs.
- Not yet: retries, timeouts per task, schedules and a cost ceiling per task (M56). The screen
  agent's "may I?" question (M52) is not a task state yet; it shows on the run.
