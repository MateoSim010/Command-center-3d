# TDR 0046 — Personal access tokens and a typed client

Status: Accepted (2026-12-23)

## Context

Spec §27 Phase 6 asks for a developer SDK. The API was only reachable from the browser: the
session cookie plus the `x-acc-request` header against CSRF. The owner's own scripts, a cron job
that starts an agent, or another tool had no supported way in. Handing them a session cookie
would give them everything, without an end date.

## Decision

**Personal access tokens.** Settings → API tokens creates a token named by the owner. It is
`acc_pat_` plus 32 random bytes, shown once; only its SHA-256 is stored, like sessions. It has a
scope and a lifetime:

- **read** (the default) allows only GET; **write** also allows changes;
- 30, 90 (the default) or 365 days, or no end, which is not recommended.

At most 20 tokens per owner. Creating and removing them is audited (`token.create`,
`token.delete`). "Last used" is noted at most once a minute.

**Bearer sign-in after the session.** A request without a session cookie may carry
`Authorization: Bearer acc_pat_…`. A session cookie always wins. Only values with the `acc_pat_`
prefix are taken, so webhooks keep their own bearer tokens. An unknown or expired token gets
401 at once. The CSRF header is still required, because scripts can send it and it keeps one
rule for every request.

**Some things need the owner in the app.** Whatever its scope, a token never reaches:

- token management itself (no token can make a stronger one);
- sign-in and account routes;
- AI provider keys;
- backups, which are a full copy of the data;
- pairing codes for new computers.

Everything a token does goes through the same services, so limits, budgets and approvals apply
as in the app. A run started by a script still waits for the owner where the app would.

**A typed client in the repository.** `packages/sdk` (`@acc/sdk`) wraps the main calls:

- health, system health;
- projects, decisions;
- agents, and starting a run;
- runs, including waiting for one to finish.

It checks every answer against the same zod contracts the app uses. Errors arrive as
`AccApiError` with status and code.

## Alternatives considered

- **OAuth with client registration:** right for third-party apps, too much for one owner's own
  scripts.
- **Fine-grained scopes per section:** more precise, but harder to choose well. Read/write plus a
  fixed list of places tokens never reach covers the risks that matter; finer scopes can come
  later if needed.
- **Publishing the SDK to npm:** needs a release process. For now it lives in the repository,
  where its types always match the server.

## Consequences

- Scripts and other tools can use the Command Center without the browser, within a scope the
  owner chose and with an end date.
- Audit events of actions done with a token show the owner as the actor; the token itself is
  not named yet.
- A leaked token works until it expires or is removed; the `acc_pat_` prefix makes it easy to
  find in code and logs.
