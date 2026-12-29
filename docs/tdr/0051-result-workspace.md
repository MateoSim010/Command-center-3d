# TDR 0051 — Result workspace

Status: Accepted (2026-12-23)

## Context

Spec §18 asks for one place for what the AI makes and for the owner's own files: a preview
that suits each kind (documents, code, tables, charts, diagrams, 3D models, images, PDF),
versions, comparing, approval and export, with a clear line between what the AI generated
and what the owner supplied. After M42–M44 replies can hold rich text, charts, diagrams and
3D scenes, and paired computers can send binary files, but nothing could be kept, reworked or
handed on.

## Decision

**Results and versions.** A result has a title, a kind, an origin and an optional project;
each change is a new numbered version that is never rewritten. Kinds: document, code, table
(CSV), chart, diagram, scene, image, pdf, model, file. The kind of a reply follows its content
(one chart, diagram or scene block is that kind; otherwise a document); a file's follows its
extension.

**Saving reads the source on the server.** "Save as result" sits under a finished chat reply,
an agent run's answer, a research report and a file in the device browser. The browser sends
only what to save (`message`, `run`, `research` or `file` with device, folder and path); the
server reads the content itself, for the owner only, so a result is always what the source
said. The owner can save it as a new result or as the next version of one of the same kind.
A result made from a reply lands in the conversation's project.

**Generated versus input.** Generated results (from the AI) are text kept in the Command
Center and can be edited into a new version. Input results (the owner's files) are shown as
they are and never edited here; text files keep a copy of what was read, binary files keep a
pointer with size and SHA-256 and are read from the computer when shown. If the file changed
since it was saved, a preview says so; a download of that version is refused instead of
handing over different bytes.

**Preview per kind.** Documents, charts, diagrams and scenes use the chat renderer (M42–M44);
code gets the coloured code block; CSV shows as a table (first 500 rows); images and PDF are
fetched as bytes and shown from a `blob:` address; models open in the 3D viewer; anything else
is download only.

**Compare, approve, export.** Two text versions compare line by line (added, removed, same;
a size cap keeps it quick). Any version can be approved or the approval withdrawn; the list
shows the newest approved version. Download serves a version as an attachment with a fitting
name (`title-v2.md`), `nosniff`, a sandboxing CSP and no caching.

**Where.** A Results section in the sidebar (filter by project and kind), a page per result,
and a Results panel in the project workspace (M33).

**Audit.** `result.save`, `result.edit`, `result.approve`, `result.unapprove`,
`result.delete` and `result.export` (category "Results").

## Consequences

- Results are owner-only, like everything else, until multi-user work is decided.
- Binary file results need the paired computer online (and an agent from M44 or later).
- Editing is plain text; a visual editor per kind is out of scope.
