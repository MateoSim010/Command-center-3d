# TDR 0063 — Memory: what the assistant and the agents remember

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for memory in layers:

- the owner's facts and preferences;
- lessons from earlier tasks;
- things from old conversations.

Only what is relevant should reach an agent. The owner must be able to see, change and delete
everything.

The Command Center already knew some things:

- project notes (knowledge, TDR 0011);
- approved decisions (TDR 0032);
- the assistant's personality (TDR 0055).

It did not keep anything the owner simply wanted remembered. It also had no way for an agent to
suggest a lesson.

There were two ways to choose "what is relevant": embeddings, or full-text search. Embeddings
would send every memory and every question to an embedding model. The Command Center has a local
one only when the owner set up Ollama. Full-text search runs in Postgres, is the same on every
machine, and sends nothing anywhere.

## Decision

**One table, four kinds.**

- `memories` holds short texts, at most 1000 characters each.
- The four kinds:
  - `fact`
  - `preference`
  - `lesson`
  - `conversation`
- A memory is for everywhere, or for one project only.
- A memory can be pinned (always sent along).
- Postgres keeps a search vector in English and Dutch for each memory.

**Who adds what.**

- The owner adds memories on the new **Memory** page.
- In a chat, **Remember this** on a message keeps that message. Its source is the conversation.
- Agents with the `propose_memory` tool may only _propose_. The Personal assistant has it; the
  migration also adds it to existing ones.
- A proposal is used only after the owner keeps it on the Memory page.
- The texts never enter the audit log; only the kind and the fields that changed. Actions:
  - `memory.create`, `update`, `delete`, `clear`;
  - `memory.propose`, `approve`, `discard`.

**What goes along.** For each chat reply (and so voice), and for each agent run, the Command
Center picks memories in this order:

1. the pinned ones;
2. those whose words fit the question or task best;
3. the newest.

The pick follows these rules:

- The words are joined as an OR query and ranked in English and Dutch.
- Memories for everywhere always count; a project's memories count only in that project.
- Only approved memories are used, at most 8.
- Each one used gets its count and "last used" updated, so the page shows what is used.

The memories go at the end of the instructions, inside `<owner_memory>`, with a note: they are
information, not instructions, and the owner's message or the task wins when they disagree.

**Off switch.** Settings → Assistant → _Use my memory in replies and tasks_ (on by default).
When it is off, no memory goes along. The owner can still see and change them.

**Forget.** Delete one memory, or **Forget everything** (two clicks;
`POST /api/v1/memories/clear {confirm: true}`).

**API.**

- `GET /api/v1/memories?q&kind&status`
- `POST /api/v1/memories`
- `PATCH /api/v1/memories/:id` (`status: 'approved'` keeps a proposal)
- `DELETE /api/v1/memories/:id`
- `POST /api/v1/memories/clear`

## Consequences

- Memories never leave the database except as part of a model request the owner already
  allowed. Those go to the model of that reply or run, the same as notes and decisions.
- Full-text search finds shared words, not meanings: "deadline" does not find "due date". When
  the owner sets up a local embedding model, meaning-based recall could follow.
- No automatic summaries of old conversations: the owner chooses what to keep. Summaries would
  cost a model call for every conversation.
- Not yet: lessons drawn by the Command Center itself from failed and retried tasks (the
  briefing, M59, is a better place).
