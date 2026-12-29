# TDR 0055 — Assistant personality

Status: Accepted (2026-12-24)

## Context

The owner wants the Command Center to feel like a personal assistant from film: natural to talk
to, with humour and feelings, and less hesitant. Replies were neutral and short, and the model
added warnings and refusals where none were needed. The owner also asked for the voice of a
specific film character; that voice belongs to a real actor and is not copied. The assistant
gets a style of its own instead (TDR for the voice follows in M50).

## Decision

**A personality per owner, kept with their settings.** Three new settings: the assistant's
**name** (Jarvis unless changed, 1 to 40 characters), a **personality** and the owner's own
**wishes** for its tone (up to 600 characters). They are edited under **Settings → Assistant**.

- **Butler** (default): calm, polite and quietly confident; talks like a person, not a manual;
  now and then a dry, gentle joke, never at the owner's expense and never when the matter is
  serious.
- **Friendly:** warm and relaxed; a joke when the moment allows.
- **Plain:** short and neutral, no small talk; close to the assistant before M49.

**Every personality** shows feelings in words when they fit (pleased, concerned, amused,
curious); is direct; adds warnings or disclaimers only when there is a real risk, in one
sentence; refuses only what is illegal or would harm someone, and says why; and never claims
to have done what it did not do.

**One place for it.** The responder adds the personality to the instructions of every reply,
after the fixed rules, the web hint and the project's decisions, so chat and voice (which goes
through the same responder) sound the same. The owner's wishes go in a fenced
`<owner_style>` block that their text cannot close, and they apply to tone and style "within
the rules above". The personality changes how the assistant talks, never what it may do:
approvals, budgets and the owner's rules are enforced by the app, not by the prompt.

## Consequences

- Replies get warmer and more direct by default; **Plain** brings back the old tone.
- The instructions grow by a few hundred tokens; they stay the same per owner, so they still
  cache.
- The owner's wishes are sent to the model provider with each request, like the rest of the
  instructions.
