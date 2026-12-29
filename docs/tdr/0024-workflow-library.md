# TDR 0024 — Workflow library: export, import, inspection, versions

Status: Accepted (2026-12-11)

## Context

Phase 4 · M19 (spec §14.4: import/export, versioning, security inspection; "sharing workflow
logic must never automatically share credentials or private project data"). With the Studio
(M18), workflows are created in the Command Center. M19 lets the owner move them between
repositories and computers, check code before trusting it, and go back to an earlier version.
Community sharing and publishers wait for a multi-user setup.

## Decision

**Export is a file.** `acc-workflow/1` JSON holds the file name, language, description, code,
its SHA-256 and the trigger settings (kind, cron, time limit, retry policy). It never contains
trigger inputs, webhook tokens, runs, results or outputs. Exports are audited
(`workflow.export`).

**Import never trusts.** The package's code must match its hash (`corrupt` otherwise), and the
file name must keep its language. The code is written as a new file through `workflow.write`; it
never replaces an existing one. It is not approved, even when the same code is approved under
another name, because approval belongs to one repository, file and version. Schedules arrive
switched off and without input. Webhooks are left out, since their tokens are never shared. The
inspection result is returned, and the import is audited (`workflow.import`).

**Security inspection.** `inspectWorkflow` (in `@acc/contracts`, so the browser and the server
use the same rules) matches patterns per language. It flags code that starts programs, uses the
network, deletes files, reads environment variables other than the workflow's own, builds code at
run time (`eval`, `exec`), hides code (encoded strings, very long lines), contains what looks like
a secret (only its start is shown), or uses paths outside the repository. The Studio shows it
live, and approvals show it next to the code. It also sets the approval's risk: warnings add
`sensitive_code` (high), and danger findings add `suspicious_code` (critical, so the owner types
the repository's name to approve). It is a help for the reviewer, not a sandbox: no findings is
not proof of safety.

**Versions.** Approved versions keep their code (M18). The Studio lists the last 20 per
workflow. Any of them can be compared with the editor or loaded into it; saving that is a normal
save, so the version runs only once it is approved, which it already is when the code is the
same.

## Consequences

- Phase 4's acceptance criteria are met for local execution. Cloud execution is deferred.
- Pattern inspection has false positives and misses things on purpose: it stays simple and
  explainable. A sandbox stays on the security roadmap.
