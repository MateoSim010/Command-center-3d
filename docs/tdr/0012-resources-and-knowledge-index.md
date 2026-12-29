# TDR 0012 — Linked resources and the read-only knowledge index

Status: Accepted (2026-12-10)

## Context

Spec §6.3–6.5: search and read the user's existing Obsidian vault without changing its structure,
link folders to projects, and retrieve knowledge progressively with visible sources. Phase 2 was
approved with Postgres full-text search first and local embeddings later (M10).

## Decision

**Resources** are folders on a paired computer, addressed like the agent addresses files:
(device, allowed root, sub-path). Kinds in M7: `obsidian` and `folder`; repositories follow in M9.
Linking asks the agent to list the folder, so only real folders inside an allowed root can be
linked.

**Sync is explicit and incremental.** `fs.walk` lists matching files (`.md`; `.txt` too for plain
folders; `.obsidian` and `.trash` skipped; at most 5,000 files). Files whose size and modification
time are unchanged are skipped; the rest are read with up to 6 requests in flight, and a content
hash decides whether the index row changes. Files no longer present are removed from the index
(not when the walk was truncated). Unreadable files (too large, not text) are counted as skipped
and the resource is marked "partly synced".

**Parsing** follows Obsidian conventions without changing the note: YAML frontmatter (invalid
frontmatter is ignored), title from `title:`, else the first `#` heading, else the file name;
tags from frontmatter and inline `#tags` (not in code); links from `[[wikilinks]]`, `![[embeds]]`
and relative Markdown links to `.md` files. Links are stored as normalised keys; a note can be
reached by its full path or its bare name, as in Obsidian. Backlinks are a GIN array-overlap query.

**Search** uses a generated `tsvector` with both English and Dutch stems (title weighted higher),
queried with `websearch_to_tsquery` in both languages. Snippets come from `ts_headline` in the
language whose stems matched, with control-character markers that the UI renders as highlights.
Search is per project unless the user explicitly picks "All projects".

## Alternatives considered

- **Read live files on every search:** slow, and impossible while the computer is offline.
- **Embeddings now:** needs either another provider and key (sending note text away) or a local
  model; deferred to M10 (Ollama), when it can stay local.
- **A file watcher in the agent:** would keep the index fresher; added later if manual sync proves
  too coarse.

## Consequences

- The index is a copy: search results reflect the last sync, and the UI shows when that was.
- Note content now lives in the database too; it is covered by the same backups and owner scoping.
- M8 can retrieve context from this index without contacting the computer.
