# TDR 0065 — Briefing and agent monitoring, from the history only

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for two things:

- the owner can ask "what have you been working on?" and gets a summary when they come back;
- the owner can follow the agents: what each one does now, how far it is, and what it costs.

The rule for both: only real history. A model that is asked what it did, without facts, makes
something up. The chat has no tools (it gets data as blocks in front of the question, like notes
and memories), so the facts have to reach it the same way.

## Decision

**Counted, not written.** The briefing service reads the database and counts. It never asks a
model.

- `GET /api/v1/briefing?since=` gives:
  - tasks that finished in the window: completed, failed, cancelled;
  - what is open now: running, queued, waiting for approval;
  - agent runs in the window, with their cost;
  - proposals that wait (decisions, memories);
  - up to 20 tasks: finished ones newest first, then what waits, then what runs.
- The window starts at `user_settings.briefing_seen_at`. Without it, it covers the last 24 hours.
  It goes back at most 30 days.
- `POST /api/v1/briefing/seen` sets that moment to now ("Got it").

**The chat gets it only when asked.** A question about recent work, in English or Dutch (a short
list of phrases such as "working on", "what happened", "bezig", "wat heb je gedaan"), gets a
`<recent_work>` block with those counts and tasks. The instructions say to answer from it only and
to say so when nothing happened. Titles cannot close the block. Voice uses the same responder, so
it answers the same way. A question always covers at least the last day, even right after "Got
it". Other questions get no block, so they cost nothing extra.

**The summary on return.** The home page shows a card while there is news: something finished or
ran since the owner last looked. In the 3D world it sits in the Activity space, with a button in
the middle that flies there. "Got it" hides it until there is new work.

**Monitoring.** `GET /api/v1/monitor` gives every agent with:

- its running runs: steps against the step limit, cost against the run budget, when it started,
  and its last event (a note or the tool it used);
- run tasks in the queue for it;
- its last 24 hours: runs, succeeded, failed, cost.

The Live page shows this as the **Agent monitor**. Bars warn at 70% and 90%. Agents that did
nothing fold into one line. Live updates (runs, run events, tasks) refetch it.

## Alternatives

- **A model writes the summary.** It reads better, but it can add work that did not happen, and it
  costs a request every time the page opens. The chat already turns the facts into words when the
  owner asks.
- **A briefing tool for the model.** The chat has no tool loop. Adding one for this alone would
  make every reply slower. The phrase check is cheap, and a question it misses still gets a fair
  answer from the conversation.
- **Seen time in the browser.** It would differ per device and voice would not know it.

## Consequences

- What the briefing says can be checked against the Activity page: same rows, same numbers.
- The phrase list can miss a wording. It is one regular expression, easy to extend.
- Plan steps are counted as agent runs. A plan's own task is counted once it finishes.
