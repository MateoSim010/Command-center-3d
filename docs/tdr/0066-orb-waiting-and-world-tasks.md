# TDR 0066 — The orb waits, and the world opens tasks and agents

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for two things:

- every state on the orb, waiting for approval too;
- opening an agent or a task from the 3D world.

The orb had seven states: idle, listening, thinking, speaking, executing, completed and error.
Work that waited for the owner only showed as amber dots around it. Those dots are easy to miss,
and nothing changed on the orb itself while it waited. The world (M47, M48) could show an agent
as a space when the chat asked for it. A task could not be shown that way. In the Activity space,
a row took the owner out of the world to a page.

## Decision

**An eighth state: waiting.** The orb is waiting while anything waits for the owner: pending
approvals and plans to approve. This is the same count as the "needs you" badge (M28), so the two
never disagree. Order, from most to least important:

1. listening, speaking, thinking (the owner is talking with it);
2. error, for a moment after a failure;
3. waiting;
4. executing;
5. completed, for a moment after a success;
6. idle.

Waiting comes above executing. Agents go on by themselves, but what waits for the owner does
not. A fresh failure still shows first, because it is short and needs to be seen.

The look is warm yellow, calm, with slow rings going out. Executing is amber with a comet, so
the two differ in colour and in movement. The 3D orb, the dust orb, the simple CSS orb and the
world's light all have it. The words under the orb say "Something is waiting for you."

**A task space.** Spaces get a sixth kind, `task`, and an optional `id`.

- The chat names a task (`{"kind":"task","name":"launch"}`). Its title is matched as for
  projects and agents.
- The world opens a task or an agent by `id`. An id that is not one of the owner's tasks or agents
  opens nothing; the name is not used then.
- The space shows the task's status, priority, project and agents, its cost against its budget,
  its try number, its result or error, and the last steps of its history. A link opens the task's
  page. Without a task it lists the open tasks and the recently finished ones. Each one opens in
  the same space.

**From the Activity space.** The Activity space now lists the open tasks. Each one opens as a task
space. A running agent opens as its agent space. Finished runs still link to their pages.
**All tasks** opens the list. The space blocks stay data only: nothing in them runs.

## Consequences

- One more state for the orb's renderers to keep in step. A test checks the order.
- Opening something in the world no longer leaves the world. The page is one click further.
- Spaces still only show what the owner's own lists return. A wrong id or name shows nothing
  about anyone else's work.
