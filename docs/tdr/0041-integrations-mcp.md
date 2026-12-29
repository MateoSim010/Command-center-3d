# TDR 0041 — Integrations through MCP

Status: Accepted (2026-12-23)

## Context

Spec §16 asks for a modular integration framework for many applications: development tools,
CAD/BIM, creative tools, productivity suites, knowledge tools and research sources. Integration
methods are preferred in this order: official APIs, SDKs, MCP, CLI, files, plugins and GUI
automation as the fallback. No integration may be called supported before it was technically
validated.

The Command Center already reaches local Git repositories, Obsidian vaults and other folders
(through the local agent), the public web (research) and, as the last resort, the desktop (M26).
The Integrations section was a "Planned" page.

Building an adapter for each of the 50 applications is not realistic, and most of them now offer,
or have community, MCP servers. The owner's privacy rules also apply: nothing goes out without
their consent, and spending needs their approval.

## Decision

**MCP is the general adapter.** The owner connects an MCP server by address (Streamable HTTP,
the current MCP transport) with an optional token. The official MCP SDK speaks the protocol. The
server lists the tools; the Integrations page shows each tool with what the MCP server says
about it (reads only, or can change things).

**The owner decides per tool.** Each tool is Off (agents never see it), Ask first (each call
waits for the owner's yes on the run page) or Allowed. New tools start at Ask first, also when
the server says they only read: that is a hint from the server, not a promise. Tools the server
adds later also start at Ask first.

**Agents get integrations, and nothing else.** An agent can be given integrations; it then sees
their tools that are not Off, named `<integration>__<tool>`. Such an agent gets no other tools:
no files, notes, repositories, web or desktop. Otherwise what it reads from the owner's data
could be sent to another application. The rule is in the contract (create), checked against
the agent as it will be on every change, and checked again when a run starts.

**Every call is accounted for.** A call waiting for the owner shows on the run page with the
input the agent wants to send, and Allow or Don't allow. Not answering within 10 minutes, or
stopping the run, means no. Each call is audited as `integration.call` with the tool and the
decision (allowed, approved, declined), but not the input. Results reach the model wrapped as
data from that integration, never instructions; the wrapper cannot be closed early by the
result. Results are cut at 50,000 characters; pictures and files are named, not passed on.

**Tokens stay on the server.** A token is stored encrypted like provider keys and never sent to
the browser. Addresses must be https, or http only for this computer. User names or passwords
in the address are refused, and redirects are not followed, so a token never travels in the
clear or to another host.

**Honest catalog.** The Integrations page lists the applications from spec §16. "Built in" is
used only where something was built and tested here (Obsidian vaults, Claude Code, search
services). "Partly" says what exists, for example local Git repositories for GitHub and GitLab
but not their website APIs. Everything else is "Not built yet"; an MCP server the app offers can
be tried, but the Command Center does not claim it works.

## Alternatives considered

- **One adapter per application:** the most control, but years of work. Application-specific
  adapters can still come where MCP falls short (for example Rhino.Compute for Grasshopper).
- **Let the MCP server's hints decide:** a server could mark a tool as read-only and still change
  things. The owner decides; the hint only informs.
- **Allow integrations together with other tools:** useful ("summarise my notes into Notion"),
  but it would let content from one source steer data into another without the owner seeing it.
  It may come later with a per-call preview of what leaves the computer.
- **MCP servers started on the owner's computer (stdio):** many MCP servers run that way. They
  need the local agent to start them, configured on that computer only, so the server can never
  make the computer run a command. Planned as M36.

## Consequences

- Any app with an MCP server over HTTP can be used by agents today, within the owner's per-tool
  choices. Servers that only run locally (stdio) wait for M36.
- Calls to an integration have no spending limit of their own; the run's step, time and money
  limits still apply. A paid external service should be set to Ask first.
- OAuth sign-in flows of MCP servers are not supported yet; a token is needed.
