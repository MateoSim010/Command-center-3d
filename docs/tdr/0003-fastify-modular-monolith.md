# TDR 0003 — Fastify modular monolith backend

Status: Accepted (2026-12-09)

## Context

Spec §4/§13.1: modular, avoid unnecessary microservices. Needs JSON APIs and streaming (SSE).

## Decision

Node.js + Fastify 5 in `apps/server`, one module folder per domain
(`src/modules/<name>/{routes,service}.ts`). Modules interact only through exported services.
Runs in development with `tsx`; production build bundled later.

## Alternatives

- Express: slower, weaker typing and validation hooks.
- NestJS: heavy decorator framework, more ceremony than needed.
- Hono: good, but less mature plugin ecosystem for sessions/rate limiting than Fastify.

## Consequences

A single deployable process. A module can be extracted into a service later if a real need appears.
