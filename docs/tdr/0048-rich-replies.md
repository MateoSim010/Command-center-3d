# TDR 0048 — Rich replies

Status: Accepted (2026-12-23)

## Context

Spec §5.4 asks the AI to choose the best form for its output: text, tables, code, diagrams,
charts, 3D previews and structured choices. The chat showed every reply as plain text, so a
comparison came as pipes and dashes and code lost its shape. Replies come from a model and may
carry text from notes, web pages or integrations, so whatever renders them must never let a
reply run code in the page or make the browser contact another site.

## Decision

**Markdown, rendered by React.** `marked` only splits a reply into tokens (GFM: tables, task
lists, strikethrough). Every element is made by the app's own React components, never from
HTML strings:

- headings, paragraphs, emphasis, lists, quotes and rules;
- tables that scroll sideways inside themselves, so the page never does (also on a phone);
- code blocks with the language, a Copy button and a small colouring of comments, strings,
  numbers and keywords for common languages (a pattern scan; nothing runs).

**Safe by construction.** Raw HTML in a reply shows as text. Links work only for `http(s):` and
`mailto:`, open in a new tab with `noopener noreferrer nofollow`; other links show only their
text. Pictures are never loaded: they show as a link, so a reply cannot make the browser
contact a tracker.

**Choices.** When the user should pick one of a few clear options, the AI ends with a block:

````
```choices
Which database?
- PostgreSQL
- SQLite
```
````

It shows as buttons (2 to 6). Tapping one sends that option as the owner's next message, the
same as typing it. Only the newest reply's buttons work, and not while a reply is being written;
older ones stay as a record. Nothing is chosen without a tap.

**Where.** Chat replies, the final answer of agent runs, and research results and summaries.
The owner's own messages stay plain text. Reading aloud uses the words only, without Markdown
signs or code. The system prompt tells the model about tables, code blocks with a language and
the choices block; spoken replies (voice) keep plain sentences.

## Consequences

- Replies that were already written in Markdown now show as intended; plain text looks as
  before.
- Diagrams, charts and 3D views build on this: they will be further block kinds rendered by the
  app (M43, M44), with the same rule that a reply only describes what to show.
