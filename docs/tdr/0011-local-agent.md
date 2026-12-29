# TDR 0011 — Local agent: pairing, connection and path-scoped access

Status: Accepted (2026-12-10)

## Context

Spec §10.2 asks for a Windows-first Local Execution Service with path-scoped access, "never
unrestricted access to the entire computer". Phase 2 needs it for the Obsidian vault, linked
folders and repositories (§6.3, §6.4). The server may run somewhere other than the user's computer
(a Codespace now, a server later), so it cannot read local files itself.

## Decision

**A separate program, `apps/agent`,** runs on the user's computer. It is plain Node/TypeScript
with no native modules, so the same code runs on Windows, macOS and Linux. It is started from a
checkout with `pnpm agent …`; a packaged installer and a Windows service come later.

**It connects out** to the server over WebSocket (`/api/v1/agent/connect`, through the same
origin as the web app). The computer needs no open ports, and the connection works through NAT.
Node's built-in WebSocket client is used, so the agent has no networking dependency; the server
uses `@fastify/websocket`.

**Pairing.** Settings shows a one-time code (8 characters from an alphabet without look-alikes,
valid 10 minutes, single use, stored as a hash). `acc-agent pair <url> <code>` exchanges it for a
random 256-bit device token, stored in the agent's config file; the server keeps only its hash.
The token is sent in the first WebSocket frame (not a header or URL, so it never appears in proxy
logs). Removing the device revokes the token and closes the connection with a close code that
tells the agent not to reconnect.

**The agent alone decides what is reachable.** Allowed folders ("roots") are defined only in the
agent's config file (`acc-agent allow <name> <folder>`). The agent reports them on connect so the
UI can show them, but the server cannot add or widen them. Requests address files as
(root name, relative path); the agent's path guard refuses absolute and UNC paths, drive letters,
`..`, NUL bytes, and — after resolving symlinks and junctions — any real location outside the
root. Credential files and folders (`.env*`, keys, `.ssh`, `.git`, …) are never listed or read.

**Protocol.** JSON frames: `hello` → `welcome`, then `request {id, method, params}` and
`response {id, ok, result|error}`. Methods in M6: `fs.list` and `fs.read` (text, ≤ 1 MB). Errors
carry stable codes that the server maps to HTTP statuses. The server pings every 30 seconds and
drops dead connections; requests time out after 15 seconds. The agent reconnects with backoff.

**Audit.** Every listing, read and refusal is audited with device, root and path, never content.

## Alternatives considered

- **Server reads files directly:** only works when server and files share a machine; rejected.
- **Agent listens on a local port:** needs inbound access and per-machine TLS; rejected.
- **Server-defined allowed folders:** a compromised server could widen access; rejected.
- **Electron/desktop app first:** more to build and sign before anything works; later, if needed.

## Consequences

- Phase 2 file, Git, task and Ollama features are added as agent methods behind the same guard.
- Live connections are held in the server process (one server instance). Several instances would
  need a shared broker; not needed for a personal deployment.
- The device token sits in a user-only file. Moving it to the OS keychain is a follow-up.
- From a Codespace, a computer's agent cannot reach the private forwarded port without extra
  steps; the agent is meant for a server reachable from the computer (or run locally).
