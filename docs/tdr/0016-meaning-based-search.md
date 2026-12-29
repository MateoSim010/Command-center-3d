# TDR 0016 — Meaning-based search with local embeddings

Status: Accepted (2026-12-10)

## Context

Word search (TDR 0012, 0013) misses paraphrases: a question about a "postponed" launch does not
find the note that says it was "delayed". The Phase 2 plan put embeddings in pgvector, computed
by a local model, so that note text is not sent to another provider just to be indexed.

## Decision

**Local only.** Embeddings come from the owner's connected Ollama (`ProviderAdapter.embed`, only
on local adapters). The owner picks the model in Settings; suggested are `embeddinggemma`
(≈ 620 MB, multilingual, the default), `nomic-embed-text` (≈ 275 MB, mainly English) and `bge-m3`
(≈ 1.2 GB, multilingual). Missing models are downloaded with the existing confirmed pull.

**What is embedded.** The existing note sections (`knowledge_chunks`), as "title › heading" plus
up to 2,000 characters, with the instruction prefix each model was trained with
(`title: … | text: …` for EmbeddingGemma, `search_document:` for Nomic). Each row stores the
vector and the model that made it; the column has no fixed size, and every query filters on the
owner's current model, so vectors of different sizes are never compared. Changing or turning off
the model deletes the other vectors.

**When.** In the background, 32 sections per request, after each sync and whenever the status is
read while sections are missing. One run per owner at a time; a run started meanwhile runs again
afterwards. A failure stops the run, is shown in Settings with "Try again", and is not retried
automatically for a minute. Chat and search never wait for indexing.

**Searching.** The question is embedded (at most 8 s; otherwise words alone are used). The 40
nearest sections by cosine distance are kept only when close enough: similarity ≥ 0.35 and
within 0.2 of the best one, because a vector search always returns _something_. Word and meaning
results are merged with reciprocal rank fusion (k = 60), which needs no common score scale. The
existing limits (6 excerpts, 2 per note, 7,000 characters) and relative relevance labels apply to
the fused list. The search page does the same per note, using the nearest section as the snippet
for notes found only by meaning and marking them "by meaning".

**Transparency.** `retrieval.method` records `words` or `words_and_meaning`; replies say "Found by
words and by meaning". Search hits carry `match: words | meaning | both`.

## Alternatives considered

- **A cloud embedding API:** better models, but sends every note away; rejected (spec §9.4).
- **Fixed vector size with an HNSW index:** faster on very large vaults, but ties the schema to
  one model. Exact search over one owner's sections (≤ 5,000 notes per folder) is fast enough;
  an index per model size can be added if real vaults need it.
- **Embedding during sync:** would make sync as slow as the model; background indexing keeps sync
  fast and survives Ollama being off.
- **Semantic-only retrieval:** misses exact names and codes that words find well; hybrid keeps both.

## Consequences

- Similarity thresholds are model-dependent; the defaults suit the suggested models and may need
  tuning per model later.
- Vectors take space (≈ 3 KB per section for 768 dimensions) and are covered by the same backups
  and owner scoping as the notes themselves.
- Without Ollama everything still works, with words only.
