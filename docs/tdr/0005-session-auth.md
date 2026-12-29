# TDR 0005 — Server-side session authentication

Status: Accepted (2026-12-09)

## Context

Phase 1 is single-user but must require login (spec Phase 1 acceptance). Passkeys/OIDC/MFA come later.

## Decision

Implement sessions ourselves on small, audited primitives rather than a full auth framework:

- Argon2id password hashing with **Node's built-in `crypto.argon2`** (Node ≥ 24.7; stability
  "release candidate" in Node 24). No native addon or install script. Parameters follow the OWASP
  minimum (19 MiB, t=2, p=1) and are stored in each PHC-format hash so they can be raised later.
  Fallback if the API changes: `@node-rs/argon2`, which reads the same PHC format.
- 256-bit random session token in an `HttpOnly` cookie; only its SHA-256 hash is stored.
- Sliding expiry, explicit logout, login rate limit.
- Registration is open only while no user exists, serialized with a Postgres advisory lock.
- CSRF: custom `x-acc-request: 1` header required on state-changing requests, plus SameSite=Lax.
- Unknown-email logins verify against a dummy hash so timing does not reveal accounts.

The design follows the session pattern documented by the Lucia project (which is now a guide rather
than a library).

## Alternatives

- Better Auth / Auth.js: capable, but bring many features (multi-tenant, OAuth providers) and
  schemas we do not yet need; revisit when adding OIDC/passkeys.
- JWT: harder revocation, no benefit for a single server.

## Consequences

Small amount of security-critical code, covered by tests. Passkeys (WebAuthn) are added in Phase 1.x.
