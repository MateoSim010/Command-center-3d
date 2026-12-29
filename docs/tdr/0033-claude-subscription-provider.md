# TDR 0033 — Claude through the owner's subscription

Status: Accepted (2026-12-23). The "chat only" part is replaced by TDR 0034: agents can use the
subscription too, with Claude Code's own tools still off.

## Context

The owner pays for a Claude subscription (Pro or Max) and wants the Command Center to use it,
not only an API key billed per token. A subscription cannot be used with the Claude API: it
signs in to Claude apps such as Claude Code. Claude Code runs headless (`claude -p`) and is
installed and signed in on the computer that runs the server.

## Decision

**A fourth adapter, `createClaudeCodeAdapter()`** (`claude-code`), behind the same
`ProviderAdapter` interface (TDR 0008):

- **Connection by program** (`credential: 'command'`): the stored value is `claude` or a full
  path to `claude`/`claude.exe`, and nothing else. It is started without a shell. Connecting
  runs `claude auth status --json` and accepts only `authMethod: "claude.ai"` (no tokens spent).
- **Models are the family aliases** `claude-code/opus` (frontier), `/sonnet` (balanced) and
  `/haiku` (fast); Claude Code maps them to the latest model, and the reply records the model
  that answered. Costs are recorded as $0: the subscription pays, within its usage limits.
- **Each reply is one `claude -p` run** with `--output-format stream-json
--include-partial-messages`, streaming text deltas. It runs in an empty temporary folder with
  `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` and `--no-session-persistence`:
  no tools, MCP servers, hooks, project instructions or saved sessions. The system prompt goes
  in a temporary file (`--system-prompt-file`), the conversation on stdin.
- **Always the subscription.** `ANTHROPIC_*` and `CLAUDE_CODE_USE_*` variables are removed from
  the child's environment, so an API key or gateway set for the server is never used instead.
- **The conversation is written into the prompt** (Claude Code takes one prompt per run). The
  prompt always starts with fixed text, so a message such as `/clear` is never run as a Claude
  Code command.
- **Chat only, no agent driver.** Claude Code has its own tools and permission system; agent
  runs keep using the Anthropic API, Ollama or OmniRoute, so this app's approvals, budgets and
  audit (spec §10) stay in charge.
- **Errors:** a rejected rate-limit event is `rate_limited` ("usage limit reached"); API errors
  in the result map like the other adapters; a missing program is `unavailable`.

## Alternatives considered

- **Reading Claude Code's sign-in token and calling the API with it:** not allowed by the
  subscription's terms, and it breaks when the token format changes.
- **The Claude Agent SDK with the subscription sign-in:** Anthropic does not allow offering a
  claude.ai sign-in through an app built on it; running the owner's own Claude Code for their
  own use is what the subscription covers.
- **Claude Code as an agent driver:** would hand file and command access to a second permission
  system that the Command Center cannot see or approve.

## Consequences

- **Personal use only.** The provider uses the subscription of whoever signed in to Claude Code
  on the server's computer; the settings card says so. It is not for a server shared by others.
- Every reply starts a process (about a second extra) and re-sends the conversation; prompt
  caching across replies is limited.
- Usage counts against the subscription's five-hour and weekly limits, which this app does not
  show; budgets record $0 for these replies.
- Claude Code must be installed on the same computer as the server (true for
  `pnpm local:start`).
