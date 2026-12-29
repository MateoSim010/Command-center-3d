# TDR 0009 — Rule-based routing, usage tracking and budgets

Status: Accepted (2026-12-09)

## Context

Spec §7.3 asks for automatic model selection with user overrides, project defaults and transparent
explanations, without ever silently switching to a materially weaker model. Spec §29 asks for usage
and cost tracking, global and project budgets, alerts at thresholds and hard limits that are never
silently exceeded.

## Decision

**Routing** is a pure, deterministic function in `packages/ai` (`routeModel`).

- **Order of precedence:** the user's explicit choice, then the project default, then automatic
  selection. A project default that is no longer offered falls back to automatic selection.
- **Automatic selection** reads simple signals from the request:
  - code in the message;
  - more than 1,500 characters;
  - deep-work words in English or Dutch (analysis, architecture, design, debugging, strategy, …);
  - more than 12 turns;
  - a large context.

  Any of these sends the request to the most capable tier. A short, simple request goes to the fast
  tier. Anything else goes to the balanced tier.

- **Within the tier,** the cheapest model wins. If a model cannot hold the conversation, the router
  only moves **up** a tier, never down.
- **Explanation:** every decision records its mode, the signals it saw, a one-sentence reason and a
  note for each candidate. This is stored on the assistant message as `messages.routing` (jsonb) and
  shown under each reply.
- **Not a separate table:** routing is 1:1 with the reply and is only ever read with it, so it lives
  on the message rather than in a `routing_decisions` table. One can be added when routing grows
  beyond replies (agents, workflows).

**Usage.** Each reply that consumed tokens writes a `usage_records` row with:

- owner, project, conversation, message, provider and model;
- token counts;
- the cost in USD at list prices, as computed by `costUsd`.

The message carries the cost too. Stopped or broken streams get no usage from the provider, but
the tokens are still billed, so we store an estimate (about four characters per token) marked
`estimated`. The UI says when totals include estimates.

**Budgets** are per calendar month in UTC:

- one global budget per owner, plus at most one per project;
- a limit, an alert threshold (percent) and a hard/soft flag.

**Enforcement.** Hard limits are checked **before** the provider is called, and the reply is refused
with `402 budget_exceeded`. Soft limits only warn. Crossing the threshold or the limit writes
`budget.alert` or `budget.exceeded` to the audit log, and the conversation page shows a notice.

## Alternatives

- **LLM-based routing (a classifier model call per message):** it adds latency and cost to every
  message, and the decisions are harder to explain. It may be revisited once real usage data exists.
- **Pre-reserving an estimated cost before each reply:** more precise near the limit, but it needs
  output-length estimates we don't have yet.

## Consequences

- One reply that starts below a hard limit can finish slightly above it. The next reply is then
  blocked. This is accepted for the single-user MVP.
- Prices come from the static model registry and must be updated when providers change them.
- The keyword lists are heuristics: users can always override, and the explanation shows why a
  model was picked.
