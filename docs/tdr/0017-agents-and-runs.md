# TDR 0017 — Agents, runs and the Activity Center

Status: Accepted (2026-12-10)

## Context

Phase 3 (approved 2026-12-10) adds agents that carry out tasks inside a project. M12 is the
foundation: a registry of agents, single read-only runs, and a place to follow every step. Code
changes (M13), orchestration (M14) and independent review (M15) build on it.

## Decision

**Own tool-use loop.** Runs use a manual loop on the Messages API, not a hosted agent service:
the tools have to reach the owner's local agent (TDR 0011), every step has to fit the existing
budgets, usage records and audit log, and the same loop has to work with Ollama. A provider adds
an `AgentDriver` (`start`, `turn`, `results`); the transcript is stored in the provider's own
format and only ever appended to, so thinking blocks go back to Claude unchanged.

**Claude turns** stream (`beta.messages.stream`) with adaptive thinking at high effort, prompt
caching on the conversation, `eager_input_streaming` on every tool and server-side fallbacks for
the newest models. A turn cut off at `max_tokens` never runs its tools; a refusal ends the run.
**Ollama turns** use `/api/chat` with tools.

**Model choice.** Routing gets a minimum tier: agent runs need at least "balanced" (Sonnet 5.5,
or a free local model of 7B parameters or more when one is installed). An agent can also pin a
model.

**Tools are code, not instructions.** M12 has eight read-only tools: project folders, note
search and reading, file listing and reading, Git status, log and diff. Every input is validated
with zod before it runs; paths are relative, `..` and absolute paths are refused, and every
folder is checked to belong to the run's project and to be allowed by the agent on the computer.
An agent only gets the tools on its own list, and nothing an agent produces can change that list:
only the owner can, through the API. Output per tool call is capped at 20,000 characters.

**Limits.** Per run: at most 50 steps (default 20), at most $20 (default $1), 15 minutes. At
most 3 active runs per owner. The owner's monthly budgets are checked before every step, and
usage is recorded per step with the run's id.

**Lifecycle.** `running` → `succeeded | failed | stopped | interrupted`. Stop aborts the current
request. Runs still marked running when the server starts are marked interrupted.

**Built-in specialists.** Researcher, Code reader and Reviewer. They can be adjusted, not
deleted. Owners can add their own agents.

**Audit.** `agent.create|update|delete`, `agent.run_start`, `agent.run_stop`, and
`agent.run_finish` recorded with actor type `agent` and the tools used.

## Consequences

- Every step is visible in the Activity Center: what the agent said, which tool it called with
  which input, and what came back.
- Nothing in M12 can change files. Writing happens in M13, in a separate Git worktree, merged
  only after the owner approves.
