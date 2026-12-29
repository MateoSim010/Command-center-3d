# TDR 0008 — AI providers and streaming chat

Status: Accepted (2026-12-09)

## Context

Phase 1 M3 needs real assistant replies from external models using the user's own API keys
(spec §7, §11), streamed to the browser, with every external transfer audited (§9.4).

## Decision

- **Provider adapters** live in `packages/ai` behind a `ProviderAdapter` interface
  (`verifyKey`, `streamChat`) that yields normalized events (`text`, `done` with usage) and throws a
  typed `ProviderError` (`invalid_key`, `rate_limited`, `overloaded`, `refused`, `aborted`, …). The
  server never sees SDK types, so adding a provider is one new adapter.
- **Anthropic first**, via the official SDK (`@anthropic-ai/sdk`). Defaults: Claude Opus 5.5,
  streaming, `max_tokens` 64000, effort `medium`. For Opus and Sonnet, refusal fallbacks are enabled
  (`server-side-fallback-2026-07-01` beta, `fallbacks: 'default'`): if the requested model declines,
  the API can retry on a fallback model, and the model that actually answered is stored on the
  message. Model list and prices are a static registry in `packages/ai`, updated with releases.
- **OpenAI is deferred** to a later milestone. The adapter interface allows it; nothing else changes.
- **Keys** are verified with the provider before they are stored, then kept encrypted (TDR 0006). A
  key the provider later rejects is marked `invalid` and the UI asks for a new one.
- **Transport:** `POST /api/v1/conversations/:id/respond` answers with server-sent events
  (`start`, `delta`, then exactly one of `done` / `error`). Validation problems (no provider, unknown
  model, reply already running) are normal JSON errors before the stream begins.
  `POST …/respond/stop` aborts the provider call; the stream then ends with the stored partial reply.
  A closed connection also aborts, so nobody pays for tokens nobody reads.
- **Persistence:** the assistant message is created as `streaming`, then completed (with model and
  token usage) or failed (keeping partial text and a displayable reason). Replies left `streaming`
  by a crash are marked failed on startup. Failed replies are excluded from the history sent to the
  model, so a retry starts clean.
- **Tests** run the real SDK against a local mock of the Messages API (`@acc/ai/testing`), in
  integration and end-to-end tests: no network, no cost, deterministic.

## Alternatives

- WebSockets: bidirectional, but more moving parts; SSE over a POST fits one reply per request.
- A multi-provider abstraction library: hides provider features (fallbacks, effort) we want to use.

## Consequences

Model prices and IDs must be maintained in the registry. Stop only reaches replies running in the
same server process, which holds for the single-process MVP.
