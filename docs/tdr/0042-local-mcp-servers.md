# TDR 0042 — Local MCP servers through the computer agent

Status: Accepted (2026-12-23)

## Context

TDR 0041 made MCP the general adapter for integrations (spec §16), over HTTP only. Many MCP
servers, among them most servers for desktop applications (Blender, Figma desktop, file
systems, local databases), run as a program on the computer and talk over stdio. Starting a
program is the most powerful thing the Command Center could ask a computer to do. The local
agent (spec §10.2) already holds that line for tasks: the owner allows each command on that
computer, and the server can only name an allowed task.

## Decision

**MCP servers are set up on the computer only.** The owner adds one with
`acc-agent mcp add <name> [--env KEY=value]... [--cwd <folder>] -- <command> [args...]`. It is
stored in the agent's config on that computer. The server and the browser can never add, change
or start a command: they only name a server that is set up there. Environment values (often
keys) stay on the computer. The agent tells the server only the name, command and arguments, so
the owner can see what runs.

**The agent hosts them.** The agent starts a server with the official MCP SDK (stdio transport)
on first use, keeps it running, starts it again on the next use if it stopped, and stops it when
the agent stops. Two new agent methods: `mcp.tools` (list a server's tools) and `mcp.call` (call
one). Unknown servers are refused (`unknown_server`); a server that does not start or answer
gives `server_failed`, in plain words.

**Same integration, same rules.** On the Integrations page the owner chooses "On a paired
computer", the computer and one of its MCP servers. This is an integration of kind `mcp_local`
(device and server name instead of an address and token). Everything from TDR 0041 applies
unchanged: per-tool Off / Ask first / Allowed, new tools at Ask first, agents with integrations
get no other tools, Ask-first calls wait for the owner, every call is audited, results are
wrapped as untrusted data. Listing tools may take up to 45 seconds (a server may need to be
downloaded first), a call up to 90.

**Offline is plain.** When the computer is offline, the integration says so and its tools return
an error to the agent; the tools last seen stay listed. A removed computer cannot be chosen.

## Alternatives considered

- **Start MCP servers on the Command Center server:** simple, but it would run any command the
  browser sends, on the machine that holds every key. Refused.
- **Let the owner set up commands in the browser:** convenient, but then a stolen session could
  make a computer run anything. Setting up stays a deliberate act on the computer itself, like
  folders and tasks.
- **Expose local servers over HTTP and connect them as `mcp_http`:** works without this change
  for servers that can do that, but most cannot, and it opens a port on the computer.

## Consequences

- Any MCP server that runs locally can be used by agents, within the owner's per-tool choices.
- The computer must be online for its tools to work.
- A local MCP server runs with the agent's own rights on that computer: the folder and task
  limits of the agent do not apply to it. The README says so; set only servers you trust.
