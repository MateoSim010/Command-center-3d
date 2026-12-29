# TDR 0067 — Phase 10 test round

Status: Accepted (2026-12-25)

## Context

Each Phase 10 milestone (M54–M60) came with its own tests. They test one part at a time: a queue,
a retry, a notification, a briefing. The last milestone checks the parts together, under load,
the way the owner will use them: many tasks at once, agents that fail, a restart in the middle of
work, the owner's data kept apart, and voice.

## Decision

**One acceptance suite**, `phase10.acceptance.integration.test.ts`, with Mock Claude and the
worker driven by hand:

- **Twelve tasks at once.** Seven normal tasks and one urgent task. Three fail at once (a request
  the model cannot process). One meets a busy model the first time and tries again.
  - While it all runs, the monitor never shows more runs than there are slots (3).
  - At the end: 9 completed and 3 failed. The busy one finishes on its second try.
  - Exactly one notification per outcome, and the failures are alerts.
  - The briefing and the monitor count the same 13 runs: 9 succeeded and 4 failed (the failed
    first try of the busy one counts as well).
- **A restart in the middle of busy work.** Five slow tasks: three run, two wait. The server stops
  and starts again.
  - All five finish, each once. The three that were cut off finish on their second try.
  - The restart makes no extra tasks and no "failed" notifications.
- **Security.** Another user's task, memory, notification, schedule and project are in the
  database.
  - Every Phase 10 route that reads, changes or deletes one by id answers 404. A task cannot use
    their project.
  - Lists, counts, the briefing, "clear all memories" and "mark all read" leave their data
    untouched.
  - Without a session every route answers 401. Without the CSRF header every change answers 403,
    and nothing changes.
- **Voice.** A spoken "wat heb je gedaan?" and "što si radio danas?" get the same
  `<recent_work>` facts as the chat, plus the rule to use only those, as a spoken reply. Another
  question gets none.

To make this testable, Mock Claude can now answer one turn with an API error (`error` on a turn),
so one agent fails while the others go on.

## Found and fixed

- The briefing did not know Croatian questions, although voice understands Croatian. The phrases
  are added.
- Two end-to-end tests read "Done" right after Start. The address changes before the run page
  replaces the Activity page, and that page says "Done" too, so the check could read the old page.
  They now wait for the run page first (fixed in M60).
- The notifications test ran two whole agent runs within the default 5 seconds. On a busy CI
  machine that was too short; it now has 20 seconds (fixed in M59).

## Consequences

- Phase 10 is done. The suite runs in about 6 seconds and stays in CI, so later changes to
  tasks, notifications, the briefing or the monitor have to keep the story consistent.
- Push while the app is fully closed (TDR 0064) is still the owner's decision.
