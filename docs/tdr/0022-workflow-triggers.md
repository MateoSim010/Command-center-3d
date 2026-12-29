# TDR 0022 — Workflow triggers: schedules, webhooks, retry and resume

Status: Accepted (2026-12-11)

## Context

Phase 4 · M17 (spec §14.3, Phase 4 acceptance: "resume eligible interrupted tasks"). Workflows
(TDR 0021) ran only when the owner started them. M17 lets them start on a schedule or from another
system, and lets runs that fail be tried again. The rule that no unapproved code runs stays as it
is.

## Decision

**Triggers belong to one workflow file.** A trigger is a schedule (a five-field cron expression)
or a webhook. Each has a time limit and a retry policy (1–5 attempts, a first delay of 10 s to
1 h). A schedule also has a fixed JSON input. Triggers can be switched off or deleted, and every
change is audited (`workflow.trigger_*`).

**A trigger runs the file as it is at that moment.** When the current version was approved, it
runs. Otherwise the run waits for the owner's approval, exactly like a manual run. Waiting runs
of the same version share one open approval, so a schedule does not ask the owner over and over.

**Schedules.** Cron is evaluated in the server's time zone. The server checks every 15 seconds.
It claims each due schedule with one conditional update (`next_run_at` unchanged), so a schedule
fires once even if checks overlap. A schedule does not start while its previous run is still
waiting or running; that time is skipped. Missed times while the server was off are not made up:
the next time is computed from now.

**Webhooks.** `POST /api/v1/hooks/workflows/:id` with `Authorization: Bearer <token>`. The JSON
body (at most 32 KB) becomes the input. The token is 32 random bytes, shown once, and stored
only as its SHA-256, which is compared in constant time. Every refusal (unknown trigger, wrong or
missing token, switched off) is the same 404. The route is rate-limited (60 a minute). It is
exempt from the CSRF header because it uses no session cookie, and audited as
`workflow.webhook`.

**Retry and resume.** A run that fails (it exits with an error, hits its time limit, or cannot
reach the computer) is retried when it has attempts left. The delay doubles each time. The retry
time is set in the same update that ends the run. The scheduler claims due retries the same way
as schedules. A run interrupted by a server restart is resumed the same way when it has attempts
left. A canceled run is never retried. The owner can stop planned retries and can run any
finished run again, with the same input.

## Consequences

- Triggered runs need the computer online. A run that cannot reach it is recorded as failed with
  the reason, so the owner sees it and its retries apply.
- A webhook token can start only that one workflow's current approved version. A leaked token
  cannot run new code; the owner deletes the trigger to revoke it.
- One server process runs the scheduler. More than one is still safe because of the
  conditional claims.
