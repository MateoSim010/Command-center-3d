# TDR 0054 — Spaces

Status: Accepted (2026-12-24); the explanation space is replaced by TDR 0071

## Context

M47 made the Command Center a quiet 3D world (TDR 0053), but a question typed there still left
the world for the chat page. The owner's approved design goes further: the AI takes the owner
_into_ a space for an answer (an explanation, their spending, a project, their notes, their
agents) and back out again. Replies are untrusted text (TDR 0048), so a reply may only describe
where to go; the app decides what that place shows, from the owner's own data.

## Decision

**The conversation stays in the world.** On the spatial landing, the first message starts an
inbox conversation as before, but the page does not change: the newest question and its reply
show under a smaller orb, with the message box to go on, **Open as conversation** (the chat
page, with the whole history) and **New conversation**. The conversation is kept for the
browser tab, so coming back to the landing shows it again. The flat landing and the chat page
work as before.

**A space block.** A reply can end with one fenced block:

````
```space
{"kind": "analytics", "title": "Spending this month"}
```
````

`kind` is `explain`, `analytics`, `project`, `knowledge` or `agent`; `title`, `name` (a project
or agent, as the owner called it) and `query` (what to look for in the notes) are optional
short texts. It is checked with zod; anything else is ignored. The system prompt tells the model
when to use it, to use the names the owner said, and never to invent data.

**Flying in.** A space is a plane straight ahead, 2,600 px behind the orb. When a reply that
has just been written holds a space block, the world flies forward over 1.9 s (one shared
camera function moves both the CSS planes and the canvas water, as in M47): the orb and the
places around it fade before they are passed, and the space fades in as the owner arrives.
Focus moves to the space's heading. **Back**, Escape, Home or the compass's centre fly back
to the message box; edges and arrows do nothing in a space, so it cannot be left by accident.
An older reply never flies off by itself; it keeps a **Show me** button to go there again. With
reduced motion the move is instant.

**What each space shows.** What the AI said stays in a column beside the space.

- **Explanation:** the reply itself, one step at a time: a step per heading, or else a step
  per picture (diagram, chart, 3D scene) with the text that leads to it, at most twelve.
  Previous and Next, or the arrow keys.
- **Spending and use:** this month's spending, the global budget and the number of replies,
  with bar charts by project and by model (the M43 charts; six bars at most, the rest folded
  into Other).
- **Project:** the named project's overview, matched by name without accents or case,
  then by a name that holds it, then by shared words. No match shows the projects to choose
  from rather than a guess.
- **Knowledge:** a note search for the query, with a search field to look again.
- **Agents:** the named agent and its runs, or every agent at work and recent runs.

**Outside the world** (the chat page and the flat landing) a space block shows as a link to
the page that holds the same: Settings for spending, the project, the note search, the agent.
An explanation shows nothing extra there: the reply already is the explanation. Reading aloud
skips the block. The voice window is not changed.

## Alternatives

- **The model picks a page by URL.** Simple, but a reply would steer the browser to any
  address; a fixed list of kinds keeps the reply's power small.
- **Tool calls for navigation.** Would need a new round trip and a model that supports tools;
  a block works with every provider and while streaming.
- **Send project and agent names to the model.** Better matching, but it sends more of the
  owner's data with every message; matching in the browser sends nothing.

## Consequences

- A question asked in the world is answered in the world; the chat page is one click away.
- Spaces only show data the page could already show; they add no endpoint and send nothing.
- The stage clips its overflow, so nothing (focus or a script) can scroll the world; a scrolled
  stage once moved the compass from under the pointer, which then rested on an edge.
