# TDR 0029 — OmniRoute as a provider

Status: Accepted (2026-12-18)

## Context

M23 (TDR 0028). OmniRoute is a gateway the owner runs on their own computer
(`127.0.0.1:20128`). It speaks the OpenAI chat API and forwards each request to the providers
configured in its dashboard, falling back between the models of a _combo_. With it the owner can
use free tiers (NVIDIA Nemotron, OpenRouter `:free` models) without a paid key here. Spec §7.1
names compatible gateways such as OmniRoute explicitly.

## Decision

**A third adapter, `createOmniRouteAdapter()`,** behind the same `ProviderAdapter` interface
(TDR 0008):

- **Connection by address** (`credential: 'url'`), stored encrypted like an Ollama address. No
  key is needed: OmniRoute accepts chat requests from the same computer without one.
- **Models are combos.** `GET /v1/combos` is readable without a key (unlike `/v1/models`); each
  combo becomes a model `omniroute/<name>`, cached like local models. The models inside a combo
  are listed in its description.
- **Tier from the name.** A combo is "fast" unless its name ends in `-balanced` or `-frontier`.
  Free models are cheapest, so without this rule the router would send them demanding work and
  agent runs. The owner raises a combo's tier deliberately, by naming it.
- **Cloud, not local** (`local: false`). The gateway is local, but requests leave the network and
  the downstream providers' terms apply (spec §11.7). The settings card says so. OmniRoute is
  never used for embeddings (TDR 0016 keeps note text local).
- **No hidden reasoning.** Every request sends `reasoning_effort: "none"`. Reasoning models such
  as Nemotron otherwise spend the output budget thinking and return empty text.
- **Streaming** uses OpenAI server-sent events with `stream_options.include_usage`. **Agents**
  use OpenAI function calling; tool results go back as `role: "tool"` with the call's id.
- **Errors** map to the existing kinds: 401 `invalid_key`, 404 `bad_request` (unknown combo),
  429 `rate_limited`, 503 `overloaded`, otherwise `unavailable`.

## Alternatives considered

- **A generic OpenAI-compatible adapter:** would also cover OpenAI, vLLM and LM Studio, but each
  needs its own model discovery, tiers and privacy label. This adapter keeps the OpenAI wire code
  small enough to extract when a second compatible provider arrives.
- **Anthropic through OmniRoute:** would lose prompt caching, adaptive thinking, refusal fallbacks
  and exact cost tracking. Claude stays on its own adapter.
- **Listing `/v1/models`:** needs an OmniRoute client key, and lists every upstream model rather
  than the combos the owner composed.

## Consequences

- **Costs are recorded as $0.** What OmniRoute's providers charge is not visible here; for free
  tiers that is correct. A combo with paid models is spent outside this app's budgets, and the
  settings card says requests go to OmniRoute's providers.
- The context window of a combo is assumed to be 32K tokens; longer conversations route
  elsewhere.
- The reply records the combo, not the model inside it that answered.
- OmniRoute must run on the same computer as the server (true for `pnpm local:start`).
