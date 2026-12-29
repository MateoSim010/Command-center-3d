# TDR 0002 — React + Vite single-page frontend

Status: Accepted (2026-12-09)

## Context

Spec §26 suggests React. The UI must later run inside a desktop shell and talk to a local server.
No server-side rendering or SEO is needed: the app sits behind login.

## Decision

React 19 + Vite SPA. In development Vite proxies `/api` to the server. Routing and data fetching
libraries (TanStack Router/Query) and styling (Tailwind + Radix primitives) are added in Phase 1 M1
when the shell is built, not before.

## Alternatives

- Next.js: SSR and its server runtime overlap with our own server and complicate a desktop shell.
- Svelte/Solid: smaller ecosystems for the component libraries we will need.

## Consequences

Static bundle that can be served by the server, a CDN, or a desktop shell.
