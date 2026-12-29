# TDR 0032 — Marketing page

Status: Accepted (2026-12-23)

## Context

The owner markets their own product (Rondo Planner) with help from AI agents in the Command
Center. They need one place for three things: the product's numbers, a content calendar from idea
to posted, and a pause button that stops all marketing agents at once. Rules set by the owner:
nothing goes out without their approval, no tracking or analytics in the product, and no customer
data leaves the product without approval.

## Decision

**Numbers come from the product, as counts only.** The product offers
`GET /api/marketing/stats` (Rondo PR #301). It returns counts: companies by status, new
companies and users in the last 30 days, revenue, activation of companies from the last 90 days,
and how new companies heard of the product. It never returns names, e-mail addresses or other
personal data. The Command Center fetches it on request and caches the answer for 5 minutes
(10 s timeout, no redirects, at most 256 KB, checked with zod).

**One key, made by the Command Center.** "Make key" creates a random 32-byte token and stores it
encrypted in the secrets service (purpose `marketing:stats`). The page shows only the token's
SHA-256, called the check code. The owner puts that hash in the product as
`MARKETING_STATS_TOKEN_SHA256`. The product compares the hash of the Bearer token in constant
time, answers 404 when no hash is set and 401 for a wrong or missing token. The hash is not
secret, so it can be pasted into a hosting dashboard. A new key replaces the old one, and
disconnecting deletes it. The stats address must be HTTPS, except on localhost.

**The calendar is a list the owner controls.** Each item has a title, channel, status (idea,
concept, approved, posted), planned date, text and notes. The Command Center never posts. The
owner copies the text, posts it themselves and marks the item as posted. Approving, marking as
posted and deleting are recorded in the audit log.

**Pausing works on a project.** The owner picks the project that holds the marketing agents and
workflows. `projects.paused_at` stops that project. Agent runs, plans and workflow launches
started by hand get a 409 `project_paused`. Runs started by the system (schedules, triggers) are
stored as failed with "Not started: the project is paused." and are not retried. Pause and resume
are recorded in the audit log.

## Consequences

- No tracking anywhere: the numbers are counts the product already holds.
- The product has to be deployed with the hash before the numbers show; until then the page
  explains the error.
- Pausing a project is general, so it can be used outside marketing too.
- The Command Center has no phone layout yet (M28). The page itself fits a narrow screen.
