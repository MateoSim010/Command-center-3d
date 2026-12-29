# TDR 0062 — Background work: a queue, schedules, retries and limits

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for agents that work in the background:

- work waits its turn instead of being refused;
- work can come back on a schedule;
- a temporary failure is tried again, with a limit;
- work that runs too long or costs too much is stopped;
- nothing is lost when the server restarts.

Tasks (TDR 0060) already follow every plan and run. But a run started while all three run slots
were busy was refused (`too_many_runs`). Only workflows had schedules (TDR 0031). A run cut off
by a restart stayed `interrupted`.

The queue could have been a separate job system (BullMQ with Redis, or pg-boss). We chose
not to. The Command Center runs on one machine, with Postgres already in place, and holds at
most three runs per owner. The task rows are the queue.

## Decision

**Queue.**

- A run task (one agent) is stored first as `pending`, without a run. If a slot is free, it
  starts at once, as before.
- Otherwise it waits. When a run ends, and on every look of the worker, the waiting run tasks
  start in priority order (urgent, high, normal, low), oldest first.
- A wrong agent or project is still refused at once (the task is not kept). A paused agent
  leaves the task waiting.
- A queued task can be cancelled before it starts.
- Plans already queued their steps (they wait for a free slot); their order follows the task's
  priority (TDR 0060).

**Worker.** Every 15 seconds (`taskWorkerMs`, 0 in tests) the server does three things:

1. It makes the tasks of due schedules.
2. It ends tasks that are past their time limit.
3. It starts queued tasks.

Tests run one look by hand with `tasks.tick(now)`.

**Retries.**

- A run is `retryable` when its model was busy or unreachable (`rate_limited`, `overloaded` or
  `unavailable`), or when a restart cut it off.
- Never for a run with a worktree or one that operates the screen. A half-made change or a
  half-done screen action is not repeated by itself.
- A retryable run task waits 30 seconds, then 60, and so on (doubled each time). Then the queue
  starts a new run. It has at most 3 tries (`max_attempts`).
- The task keeps its earlier runs (`earlier_runs`) and what they cost. The history records each
  retry with the reason.
- A plan step whose run was retryable runs once more (`plan_steps.attempt`, at most 2).

**Restart.**

- At start-up, `recoverInterruptedRuns` marks runs that were running as `interrupted`. They are
  retryable when they had no worktree.
- Tasks then catch up. Interrupted run tasks are queued again, and queued tasks start.
- Runs of earlier tries never become tasks of their own.

**Limits.**

- Every task has a budget (`budget_usd`, default $5, at most $50) and a time limit
  (`timeout_min`, default 120 minutes, at most 24 hours).
- A run task's run gets what is left of the budget as its own spending limit.
- A plan is canceled when its planning and step runs together cost more than its budget.
- The time limit counts from when the work started (`started_at`: running or assigned), not
  while a plan waited for approval.
- Past it, the plan is canceled or the run stopped. The task shows as failed, with the reason in
  plain words. It is audited as `task.end` (by the system).

**Schedules.**

- `task_schedules` holds:
  - the work: title, description, project, an agent or none (a plan);
  - its settings: priority and budget;
  - when it runs: a five-field cron line in the server's local time (the workflow parser), and
    whether it is on.
- When a schedule is due, it is claimed first, so it never makes two tasks. Then it makes a task
  with a `scheduled` event.
- Its next time is worked out from now: missed times while the server was off become one task,
  not many.
- API: `GET/POST /api/v1/task-schedules`, `PATCH/DELETE /api/v1/task-schedules/:id`. It is
  audited as `task.schedule_*`.

**Web.**

- The Activity Center has **New task**: what, project, who (an agent or a plan), priority,
  budget and time limit. With a cron line in **Repeat** it saves a schedule instead.
- **Schedules** lists them, with an on switch and delete.
- The task page shows:
  - the cost against the budget, and the time limit;
  - the tries, with links to earlier runs;
  - "Waiting for a free slot" or "Tries again at …".

## Consequences

- No new service to run or watch: one table more, a few columns, one timer.
- The queue is as reliable as the database. Two servers on one database would both start
  queued work. That is not supported (one machine, Phase 10 answers).
- Not yet:
  - an earlier try of a plan step does not count towards the plan's cost;
  - schedules use the server's time zone, not a chosen one;
  - the time limit is checked every 15 seconds, not to the second.
