# TDR 0038 — Decision Registry

Status: Accepted (2026-12-23)

## Context

Spec §6.6 asks the Command Center to keep project continuity across conversations: decisions,
the reasons for them and the alternatives that were rejected. It names a Decision Registry with
the states Proposed, Under review, Approved, Rejected, Superseded and Deprecated, and says
important project decisions must never be silently rewritten. Spec §9.3 adds that agents must
never approve critical actions or grant themselves more authority.

Until now a decision lived only in a chat message or a note. Chats and agents did not know what
had already been decided, so the owner had to repeat it, and nothing showed when a decision
changed.

## Decision

**A decision belongs to a project.** It has a title, the decision itself, why, the context (the
question or situation) and the options not chosen, each with why not. It records who proposed it:
the owner, or an agent run (with a link to that run).

**States follow fixed transitions.** Proposed → Under review, Approved or Rejected; Under review →
Proposed, Approved or Rejected; Approved → Deprecated or Superseded; Rejected → Proposed.
Superseded and Deprecated are final. Every other move is refused (`invalid_transition`). An
approved decision gets a decided date; moving back clears it.

**Nothing is rewritten silently.** Only proposed and under-review decisions can be edited. An
approved decision is fixed (`decision_fixed`): to change it, the owner supersedes it. Superseding
creates a new approved decision and marks the old one Superseded with a link to the new one, in
one transaction. Every change is a row in `decision_events` (created, edited with the earlier
values, or a status change with an optional note) and is audited (`decision.*`).

**Agents propose, the owner decides.** Agents get two tools: `list_decisions` and
`propose_decision`. A proposal is always stored as Proposed; there is no tool to approve, reject,
edit or supersede. The API routes that do so are owner-only. Proposed and under-review decisions
show up under "What needs you" in the project overview.

**Chats and agents know what was decided.** For a project chat or an agent run in a project, the
30 most recent approved decisions are added to the system prompt in a `<project_decisions>` block
(text escaped), with an instruction to follow them and to propose a new decision rather than
contradict one. If this lookup fails, the chat or run goes on without it.

**The project page shows the registry.** A Decisions card lists what is still to decide, what is
approved and earlier decisions. Each decision has its own page with its history, the allowed
status changes (with a note) and, for approved decisions, Supersede.

## Alternatives considered

- **Decisions as notes in the vault:** easy to write, but no states, no history and nothing
  stops an agent from changing one.
- **Let agents approve low-risk decisions:** spec §9.3 allows bounded autonomy, but a decision
  steers every later chat and run. Classification (operational, technical, strategic, critical)
  is left for later, when there is use to base the bounds on.
- **Edit an approved decision in place with a version history:** the history would be there,
  but the decision would still change under earlier work. Superseding keeps both side by side.

## Consequences

- Decisions are only as complete as what the owner records or approves; nothing is extracted
  from chats automatically.
- The prompt gets longer with every approved decision, up to 30. Older approved decisions are
  still listed on the page and through `list_decisions`.
- Agents created before this milestone do not have the new tools until the owner adds them.
- While building this, a PATCH on an agent with only a name was found to reset its description
  and model, because zod's `.partial()` keeps defaults. Update schemas are now built from fields
  without defaults, with a regression test.
