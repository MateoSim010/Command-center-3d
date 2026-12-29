# TDR 0010 — Settings, interface language and the audit viewer

Status: Accepted (2026-12-09)

## Context

Spec Phase 1 asks for a theme setting, an English/Dutch interface, an audit log the owner can read,
and an acceptance test that proves data survives a restart.

## Decision

**Settings** are one typed row per user in `user_settings` (theme `dark|light|system`, language
`en|nl`), read with `GET /api/v1/settings` and changed with `PATCH /api/v1/settings`. Every change
is audited as `settings.update`. Defaults (`dark`, `en`) apply when no row exists.

**Applying preferences.** The web app applies a change immediately, keeps a copy in
`localStorage` and saves it to the server. A small script in `index.html` sets `data-theme` and
`lang` before the first paint, so there is no flash of the wrong theme. After sign-in the server
value wins, so preferences follow the user to another browser.

**Translations** are plain typed objects, without an i18n library. `en.ts` is the source of truth
and defines the message keys; `nl.ts` has the type `Record<MessageKey, string>`, so a missing or
misspelt Dutch string is a compile error. Placeholders use `{name}`. Dates, numbers and currency use
`Intl` with the chosen language. Routing explanations are stored as structured data and turned into
text in the browser, so old replies show in the current language. AI replies are not translated:
the model answers in the language it is written to.

**Audit viewer.** Events get an `owner_id`, so system events (budget alerts, failed logins) belong
to an owner's log without relying on metadata. `GET /api/v1/audit` pages with a `before` cursor
(newest first, 50 per page) and filters by category (`auth`, `provider`, `ai`, `budget`, `project`,
`conversation`, `settings`), matched as an action prefix. The log is read-only.

**Restart acceptance test.** `e2e/z-restart.spec.ts` starts its own API server, kills it with
SIGKILL while a reply is streaming, starts it again and checks that the session still works, the
data is still there, and the interrupted reply is stored as an error with the text received so far.

## Consequences

- Adding a language means adding one file; the compiler lists every string it still needs.
- Adding a setting means a column and a migration: no untyped values.
- Older audit events were backfilled with `owner_id` by migration 0005.
