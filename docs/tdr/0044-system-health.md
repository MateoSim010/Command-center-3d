# TDR 0044 — System health and low-risk maintenance

Status: Accepted (2026-12-23)

## Context

Spec §21 asks the Command Center to watch itself: service health, errors, resource use, provider
availability, database health, storage, costs and connectivity, with maintenance
recommendations. Spec §13.6 allows low-risk maintenance to run on its own within policy, and asks
for approval for anything bigger. Until now there was only `/api/health` (database ping) for
monitors. The owner had to look in several places to see whether something needed them.

## Decision

**One page of checks, measured, never changing anything.** Settings → System health shows eight
checks, each OK, Check or Needs you:

| Check     | Measures                                                 | Needs a look when                                                    |
| --------- | -------------------------------------------------------- | -------------------------------------------------------------------- |
| Server    | version, Node, uptime, memory                            | never (information)                                                  |
| Database  | answer time, size, connections                           | slower than 500 ms; Needs you when it does not answer                |
| Disk      | free space where backups go                              | under 5 GB or 10 %; Needs you under 1 GB or 2 %                      |
| Backups   | the last checked backup (TDR 0043)                       | none, or the last one failed (Needs you); off, or older than planned |
| Computers | paired computers online                                  | computers are paired but none is online                              |
| Providers | AI connections, and which no longer work                 | a key stopped working                                                |
| Failures  | agent and workflow runs that failed in the last 24 hours | any                                                                  |
| Costs     | spending this month against budgets                      | a budget nearly used up; Needs you when one is used up               |

The server returns facts (numbers, times), not sentences; the app words them in the owner's
language and links to where it can be fixed.

**Maintenance removes only what has no use.** Once a day, or when the owner clicks "Do it now",
the server:

- deletes expired sign-in sessions;
- deletes device pairing codes older than a day that were used or have expired;
- runs `ANALYZE` so the database keeps choosing fast query plans.

Each run is audited as `maintenance.run` with what it did. The page shows the last run from the
audit log, so there is no table for it. Nothing that the owner could still use, such as run
history, chats or archived projects, is removed; "archiving is not deletion" (§12.3).

## Alternatives considered

- **Automatic retention of old runs and logs:** spec §12.3 allows it. But deleting history is
  not low-risk and is hard to undo, so it waits until the owner sets a policy.
- **Self-healing actions (restarting the database, reconnecting providers):** these change the
  system. The checks give advice with a link instead; repairs stay with the owner.
- **Checks in the health endpoint for monitors:** `/api/health` stays small and
  unauthenticated. The detailed checks show the owner's data, so they need a sign-in.

## Consequences

- Problems that used to be found by accident (no backups, a full disk, an expired key) are on
  one page, linked from Settings.
- The checks cost a few small queries and run when the page is open (every 30 seconds).
- Retention rules and anomaly detection are left for later milestones.
