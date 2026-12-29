# TDR 0007 — Frontend libraries: React Router, TanStack Query, Tailwind CSS

Status: Accepted (2026-12-09). Refines [TDR 0002](0002-react-vite-frontend.md).

## Context

Phase 1 M1 adds the application shell, routing, server-state handling, and a design system.
TDR 0002 named TanStack Router as a candidate.

## Decision

- **React Router 8 (declarative mode)** for routing. The app has a small, flat route tree and an
  auth gate; React Router is the most widely used option and needs no code generation or plugin.
  TanStack Router's type-safe search params are not needed yet.
- **TanStack Query 5** for server state (caching, retries, mutations). Auth status is a query that
  login/register/logout update directly.
- **Tailwind CSS 4** (Vite plugin) for styling. Design tokens live as CSS variables in
  `apps/web/src/styles.css` and are exposed to Tailwind through `@theme`, so the light theme (M5)
  only redefines variables.
- **lucide-react** for icons (tree-shaken, MIT).
- Shared primitives live in `apps/web/src/components/ui.tsx` until a second consumer justifies
  `packages/ui`.

## Alternatives

- TanStack Router: stronger typing, more setup; revisit if routes become deeply nested.
- CSS Modules / vanilla CSS: workable, but slower to build a consistent design system.
- A full component kit (MUI, Chakra): heavy, and its look conflicts with the spec's visual identity.

## Consequences

Small dependency set. Accessible behaviour (focus management, dialogs, menus) must be built or
taken from Radix primitives when complex widgets arrive.
