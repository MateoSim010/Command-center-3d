# TDR 0058 — Screen tasks from a conversation

Status: Accepted (2026-12-24)

## Context

The owner wants agents that operate the screen, made from a conversation. They chose that such
a task is approved once, not step by step, as long as they can stop it or take over at any time
(Phase 9). The Desktop operator (TDR 0037, M26) could already work in "watch" mode without a
yes per step, but it could only be started from the Activity Center, always needed a project,
and in watch mode it would also send, buy or delete without asking, if the task asked for it.
The owner's rule is that sending, spending and deleting always ask first.

## Decision

**A ```screen block in a reply.** When the owner asks for work in apps on their screen (more
than opening something, which M51 does), the chat instructions let the AI propose
`{"task","title","agent"}`. The chat shows it as a **Screen task** card:

- The task is in an editable box, with the computer (online, desktop control on) and the agent.
  That is a saved screen agent the owner named, or else the Desktop operator.
- **Start** is the one approval. The run starts in watch mode, and the card shows the live
  screen with Pause, Take over, Give back and Stop (the same panel as the Live Agent View). When
  the run ends, the card shows its answer and a link to the run. The run id is kept per block, so
  a reload shows the run, not a new Start.
- **Save as screen agent** makes an agent with the desktop tools only. Its instructions are the
  operator's, plus the task it was made for. It is listed under Agents, and can be started again
  from there or by name in a later screen block.

**Asking before a step that cannot be undone.** Every desktop agent gets the tool
`desktop_confirm`, at run time, so agents stored before it existed get it too. Its instructions
say to call it before sending, buying, paying, deleting, publishing or signing in, even when the
task asks for it. It waits for **Allow** or **Skip** in every mode. Switching to watch mode does
not answer it.

**No project needed for screen-only agents.** A run of an agent that has only desktop tools may
leave out the project, because its tools reach no project's files, notes or decisions. Any other
agent still answers `project_required`. Budgets still apply (the owner's monthly limit).

## Alternatives

- **Start the run straight from the reply.** Faster, but then the AI would decide that a screen
  task starts. The owner chose one approval, and Start is that approval.
- **Detect risky clicks ourselves** (for example a "Send" button on screen). It is not reliable
  across apps. The agent knows what it is about to do and says so in its question, and the owner
  still sees every step on the live screen.
- **A separate project for screen tasks.** Adds a project the owner never made. Leaving the
  project out is simpler for agents that cannot use one.

## Consequences

- "Send the weekly report from Outlook" becomes one approval, then a question before the send.
- Step-by-step approval stays available: the "Ask me before each step" switch in the panel.
- A model that ignores the instruction could still click Send without asking. The owner watches
  the live screen and can stop it at once, and the run's timeline keeps every step.
