# TDR 0039 — Adaptive project workspace

Status: Accepted (2026-12-23)

## Context

Spec §5.3 gives every project an adaptive workspace with panels (chat, tasks, agent activity,
files, knowledge, research, results, settings…). The workspace should adapt to the current
task. The owner must be able to resize, rearrange and pin panels, save layouts and switch
between them, and a panel the owner is working with must never move or be replaced unexpectedly.

The project page was a fixed column of cards: overview, conversations, linked folders, decisions
and AI & budget. Agent runs and research for a project were only visible on their own pages.

## Decision

**Seven panels.** Overview, Conversations, Agent activity (the project's latest runs), Research
(the project's latest research), Linked folders, Decisions and AI & budget. Each existing card
became a panel; the two new panels show the six latest items and link to their full page.

**The owner's arrangement wins.** A project stores its own arrangement: the order of the panels
and, per panel, half or full width, pinned and hidden. Without one, the default applies, with the
overview pinned on top. Pinned panels come first, in the owner's order, and never move by
themselves. Width counts on wide screens (two columns); a phone always shows one column. Panels
are moved with up and down buttons in an Arrange view, which also works on a phone and with a
keyboard.

**Adapting is counted, not guessed.** When adapting is on (the default), unpinned panels are
ordered by what they have going on: something that needs the owner first (a decision to make, an
approval, a failed run, notes that failed to sync or are stale), then something running (a run,
a plan or research), then quiet panels, and empty ones last. The signals come from data the page
already loads; no AI is used. Panels with the same signal keep the owner's order. Conversations
never sink for being empty. A small "Needs you" or "Running" label says why a panel moved up.
The owner can turn adapting off per arrangement.

**Nothing moves while the owner works.** While the pointer or keyboard focus is inside the
workspace, the shown order is held. It catches up once the owner leaves the workspace. Changes
the owner makes in Arrange apply at once.

**Layouts are saved copies.** The owner saves the current arrangement under a name and can
apply it to any project. Applying copies it; the project remembers which layout it came from
until it is changed. Saving under an existing name replaces that layout; deleting a layout
leaves the projects that used it as they are. "Default" removes the project's own arrangement.

**Stored arrangements are checked.** The server validates an arrangement on the way in (known
panels, each once, known sizes) and again on the way out: a stored arrangement that no longer
fits falls back to the default instead of breaking the page. Panels added later appear after
the stored ones. Layout data holds no content, so it is not audited.

## Alternatives considered

- **Drag and drop with free resizing:** closer to a desktop app, but hard to use on a phone and
  with a keyboard, and it needs a library. Up/down buttons and two widths cover the need; drag
  and drop can come on top later.
- **Store layouts in the browser:** no server work, but the arrangement would differ per device
  and be lost when the browser data is cleared.
- **Let an AI choose the arrangement:** costs money on every visit and is hard to predict.
  Counted signals are cheap, explainable and stable.
- **Layouts linked live to projects:** changing a layout would rearrange every project that uses
  it, including one the owner is working in.

## Consequences

- With adapting on, the order can change between visits. The labels say why, pinning keeps a
  panel in place, and adapting can be turned off.
- Wide screens use up to two columns, so the page is wider than before (`max-w-6xl`).
- Files, code, git, documents, visualizations and results from the spec's list are not separate
  panels yet: files and repositories are in Linked folders, code changes in Agent activity.
