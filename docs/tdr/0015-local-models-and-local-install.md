# TDR 0015 — Local models (Ollama) and the local install

Status: Accepted (2026-12-10)

## Context

The owner wants to use the Command Center as a dashboard on their own computer, with AI that runs
locally. Spec §7.1 lists local models; spec §7.5 favours local processing for private data. Until
now the app ran from a Codespace in development mode (two ports, hot reload), and only Anthropic
models were available.

## Decision

**Ollama as a provider adapter.** `createOllamaAdapter()` implements the same `ProviderAdapter` as
Anthropic. Three additions to the interface:

- `credential: 'url'`: connecting stores the server address, encrypted like an API key, instead
  of a key.
- `listModels`: the installed models, cached for 15 seconds.
- `pullModel` and `deleteModel`.

How local models are described and called:

- Model ids are `ollama/<name>`.
- They cost nothing. Models up to 4B parameters are "fast"; larger ones are "balanced". A local
  model is never "frontier".
- Every chat asks Ollama for an 8,192-token context.
- The server calls Ollama directly. Nothing goes through a cloud service.

**Routing.** Routing is unchanged: pick the cheapest model of the tier the request needs. Because
local models are free, simple requests go to them whenever they are installed. When no connected
model reaches the tier a request needs (for example, only local models), the router now uses the
most capable model that fits and says so, instead of refusing. The rule "never silently weaker"
still holds: the reason shown says that no stronger model is connected.

**No download without OK.** A pull needs `confirmed: true`. The app sends it only after a dialog
that names the model and its approximate size. Downloads run on the server with progress the app
polls; they can be canceled and are audited.

**Local install.** `pnpm local:setup` does the one-time work:

- checks Node and Docker;
- creates `.env` with a random master key;
- starts Postgres and applies migrations;
- builds the web app.

`pnpm local:start` serves the API and the built app together on `http://localhost:3000`, bound to
127.0.0.1 only. The server serves the app when `WEB_DIST` is set; files are only read from inside
that folder, and unknown paths get `index.html`. Cookies are `Secure` only when the web origin is
HTTPS.

## Alternatives considered

- **Ollama through the local agent:** would let a remote server use the computer's GPU. More
  moving parts, and not needed when the app runs on that computer. Possible later.
- **OpenAI-compatible endpoint of Ollama:** works, but the native API reports token counts and
  model management in one place.
- **Bundled Postgres instead of Docker:** fewer requirements, but a second database setup to
  maintain. Docker Desktop is a one-time install.
- **Electron app:** packaging and signing cost too much for now. The browser at localhost is
  enough.

## Consequences

- Local embeddings for meaning-based search move to M11. They can reuse this adapter
  (`/api/embed`).
- Long conversations exceed a local model's 8K context sooner; the router then picks a larger
  context (Claude) or says the conversation is too long.
- Download sizes in the app are approximate (Ollama has no local size lookup before a pull).
