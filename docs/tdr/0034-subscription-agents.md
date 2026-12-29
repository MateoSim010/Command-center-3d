# TDR 0034 — Agents through the owner's Claude subscription

Status: Accepted (2026-12-23)

## Context

TDR 0033 added Claude through the owner's subscription (Claude Code, `claude -p`) for chat only.
Agents kept using the API, Ollama or OmniRoute, because Claude Code's own tools and permission
system would bypass this app's approvals, budgets and audit. The owner wants the agents (for
example the marketing agents of M29) to use the subscription too, without that bypass.

## Decision

**The Claude Code adapter gets an agent driver** (`AgentDriver`, TDR 0012), and Claude Code stays
only the model:

- **Claude Code's tools stay off**, as for chat: `--tools ""`, `--strict-mcp-config`,
  `--setting-sources ""`, `--no-session-persistence`, an empty temporary folder and the
  subscription-only environment.
- **One turn is one `claude -p` run with structured output** (`--output-format json
--json-schema`). The schema allows a note (`text`) and a list of `calls`, each with the name of
  one of the run's tools and an input object. The agent's instructions go in
  `--system-prompt-file`.
- **The prompt starts with fixed text**, explains how to ask for tools, lists the tools with
  their input schemas, and gives the run so far (the task, earlier replies, tool results) as JSON.
  `<` is escaped in that JSON, so text from a file cannot close a tag of the prompt.
- **This app runs the calls**, exactly as for the other providers: `runTool` checks that the
  agent has the tool and validates the input; write tools work in the run's worktree; merges,
  checks and Git writes still need the owner's approval; every call is in the run's events and
  the audit log. Results go back in the next turn.
- **No calls means done.** Costs are recorded as $0 (the subscription pays); the token counts are
  kept. A reached usage limit (HTTP 429) is `rate_limited`, with a message about the
  subscription.

Plans (the orchestrator) and reviews use the same driver, so they can run on the subscription too.

## Alternatives considered

- **Claude Code with its own tools, or this app's tools through MCP inside one Claude Code
  run:** the whole run would happen inside Claude Code, outside this app's turn loop, limits and
  events. Rejected.
- **The Claude Agent SDK or the sign-in token:** not allowed for a subscription (TDR 0033).

## Consequences

- Automatic model choice picks the cheapest model of the tier a run needs. With the subscription
  connected that is `claude-code/sonnet` for agents ($0), so agents use the subscription first.
- Budgets do not slow these runs down ($0); the step limit per run still applies. Usage counts
  against the subscription's five-hour and weekly limits, which this app cannot see.
- Each turn starts a process and re-sends the run (about 2–3 seconds per turn with Haiku).
  Long runs send more text per turn; the step limit keeps that bounded.
- Tool calls come from structured output, not from native tool use. Unknown tool names or wrong
  input are answered as errors to the model, as for the other providers.
