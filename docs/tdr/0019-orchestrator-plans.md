# TDR 0019 — Orchestrator: plans the owner approves

Status: Accepted (2026-12-10)

## Context

Phase 3 · M14 (spec §8.2): a goal that needs several agents becomes a plan. The approved rules
are that nothing runs before the owner approves the plan, that agents work freely inside their
own worktree, and that the owner still approves every merge (TDR 0018).

## Decision

**Drafting.** Creating a plan stores it as `planning` and makes one model call in the background
(routed like agent runs, at least a balanced model). The system prompt lists the owner's agents
(id, name, description, tools, whether they change files) and whether a repository was chosen.
The model must call one tool, `propose_plan`, whose input is validated like any model output:
at most 8 steps, each with a title, an agent, a complete task, and the (1-based) earlier steps it
needs. Steps that name an unknown agent, or an agent that changes files when no repository was
chosen, fail the plan with a clear message. Its cost is recorded in usage and shown on the plan.

**Approval.** The plan becomes a `draft`. The owner can change, reorder, add and remove steps;
the server checks the same rules again. A step can only depend on earlier steps, so a plan
never has a cycle. Approving is one conditional update (`draft` → `running`).

**Running.** A step starts as an ordinary agent run as soon as every step it depends on has
succeeded, so independent steps run in parallel, within the limit of 3 runs at once (a step
that finds no free slot waits for one). Its task carries the results of the steps it depends on
(at most 4,000 characters each). A step whose run changed code is `review` until its merge is
decided: approved and merged → `succeeded`; discarded, expired or failed → `failed`. So a step
after it always builds on merged work. A step after a step that did not succeed is `skipped`.
When every step has ended the plan is `succeeded` (all succeeded) or `failed`.

**Moving on.** The run service and the Git service tell the orchestrator when a run ends or a
merge is decided; it then re-reads that owner's running plans. Work on one plan is serialised
in-process, so a step never starts twice and never after a cancel. Approvals expire lazily, so
reading a running plan also brings it up to date. On start, running plans move on from where
their runs are; plans still being drafted are marked failed (interrupted).

**Cancel.** Running steps are stopped and waiting steps will not start. Changes already waiting
for review stay pending: the owner still decides on them.

## Consequences

- Plans add no new power: every step is an agent run with that agent's tools and limits, and
  every code change still needs the owner's merge approval.
- One server process is assumed (the in-process queue), like agent runs.
- Not yet: replanning after a failure, steps that loop until a review passes, and risk-based
  approvals (M15).
