# TDR 0020 — Independent review, risk levels and agent performance

Status: Accepted (2026-12-10)

## Context

Phase 3 · M15 (spec §8.5, §8.6, §9.1, §28). The approved rule stays: the owner approves every
integration, and nothing is approved automatically. M15 helps the owner decide well. It shows how
risky each approval is and why, adds an independent check of agents' work, and measures how agents
have done.

## Decision

**Risk on every approval.** Each approval stores a level (`low`, `medium`, `high`, `critical`) and
its reasons (`code`, `level`, `detail`). The level is the highest level among the reasons. The rules
are plain and testable (`packages/contracts/src/quality.ts`):

- Owner requests: switch low, pull, commit and task medium, push high.
- Agent merges start at medium (changes your branch). They become high for: many changes (more
  than 20 files or 500 lines), deletions, dependency manifests or lock files, build, deploy,
  container or migration files, auth, secret or crypto paths, failing checks, a cut diff, or a
  review that asks for changes or advises against merging. They become critical for CI pipelines
  and Git hooks (code that runs automatically, often with secrets), or a critical review finding.
- No check on the final version, and a review that is not finished, are reasons but do not raise
  the level above medium.

What approving needs depends on the level: low and medium a click; high an explicit "I reviewed
it"; critical typing the repository's name. The server checks this against the stored risk, so an
approval cannot go through on a screen that is out of date (`409 confirmation_required`).

**Independent review.** When a run proposes a merge, the server starts a review automatically. The
owner can review any finished run again. A review is one model call (routed like agent runs) that
must call `submit_review`. Its output is validated: verdict, summary, requirements met, findings
with severity, remaining risks and what could not be verified. The reviewer gets the task, the diff
(up to 120,000 characters, and told when it was cut), the changed files and the measured checks.
It never sees the author's transcript, and it is told that the author's own account is
unverified. Test evidence comes from the run's events and never from a model. For each check the
review takes its last result, and marks it stale if files changed after it ran. The finished
review updates the pending merge's risk. Reviews still running when the server stops are marked
interrupted on start.

**Performance.** The owner rates finished runs up or down, with an optional note. Each agent shows
facts, not one score: succeeded vs. unsuccessful, merges proposed, merged or declined, the latest
review verdict per run, ratings, total and average cost, and average duration. The orchestrator
gets a one-line track record per agent and prefers the better one when several agents fit.

## Consequences

- Risk informs and gates confirmation; it never approves anything by itself. Auto-approval of
  low-risk work is a separate decision for later.
- The review adds one model call per proposed merge; it counts toward budgets and is shown with
  its cost.
- Path-based rules can miss risky changes in unusual places. They are reasons to look more
  closely, not proof that a change is safe.
