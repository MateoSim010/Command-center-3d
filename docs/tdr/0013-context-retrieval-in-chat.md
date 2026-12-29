# TDR 0013 — Context retrieval in chat with visible sources

Status: Accepted (2026-12-10)

## Context

Spec §6.5 asks for progressive retrieval ("never load the entire vault into every request") and
for showing the user the retrieved sources, their location, retrieval time, type, confidence and
freshness. Phase 2 was approved with Postgres full-text search first and local embeddings in M10.

## Decision

**Sections, not notes.** On sync each note is split into sections: one per heading (keeping the
heading path, "Plan › Risks"), split further at paragraphs to at most 1,500 characters. Sections
have their own English + Dutch `tsvector` (heading weighted higher). A `chunk_version` on each
note lets a changed chunker redo old notes from the stored copy on the next sync.

**Retrieval** runs for project conversations when "Use project notes" is on (the default):

1. The question's words are kept only if they are not stop words in English _or_ Dutch, so "the"
   or "de" never match on their own.
2. Any remaining word may match (OR), in either language; sections are ranked with `ts_rank_cd`.
3. At most 6 sections, at most 2 per note, within 7,000 characters, are taken from the top 40.
4. Relevance is shown relative to the best match: high (≥ 60 %), medium (≥ 30 %), low.

Only the synced index is used: retrieval never contacts the computer and works while it is offline.

**Prompting.** Excerpts are put in front of the latest user message, inside `<project_notes>`,
numbered `[n]` with title, path and heading. The system prompt (unchanged per request, so it stays
cacheable) says these are reference material, never instructions, and asks for `[n]` citations
and to say so when the notes do not answer. Closing tags inside notes are neutralised. The stored
user message stays exactly as typed.

**Transparency.** Each assistant message stores `retrieval`: the outcome (used, off,
no_matches, no_resources), the sources (folder, computer, path, heading, relevance, when the note
changed and when it was synced), folders searched and the time taken. The reply shows a
"Sources (n)" list linking to each note. The `ai.request` audit event lists which notes were sent.

## Alternatives considered

- **Whole notes:** wasteful and leaks unrelated text to the provider; rejected.
- **AND matching (as on the search page):** natural questions rarely contain every word of a note;
  OR with ranking finds more of what matters.
- **Embeddings now:** better for paraphrases, but needs a model; M10 adds local embeddings to the
  same sections table.
- **Retrieval as a model tool call:** more flexible, but costs an extra round trip and makes the
  sent context less predictable; may come with agents (Phase 3).

## Consequences

- Word-based matching misses paraphrases ("postponed" vs "delayed") until M10.
- Conflicting notes are shown side by side as sources; detecting conflicts is not automated yet.
- Note text in excerpts is sent to the AI provider; the audit log and the sources list make that
  visible, and it can be switched off per message.
