# TDR 0043 — Encrypted, restore-checked backups

Status: Accepted (2026-12-23)

## Context

Spec §12.4 asks for independent, encrypted backups with integrity checks and recovery tests:
"a backup is not considered successful until its recoverability has been validated". The
security model listed "encrypted, restore-tested backups" as planned since Phase 2. All
operational data of the Command Center lives in PostgreSQL: projects, chats, decisions, agent
runs, approved workflow versions, settings, the audit log and the encrypted provider keys.
Source code stays in Git and knowledge in Obsidian (§12.2); those have their own history and are
not copied.

The Command Center runs on the owner's computer, with PostgreSQL in Docker. `pg_dump` is not
always installed next to the server.

## Decision

**A logical backup made by the server itself.** Every table in the `public` schema is read in
one read-only snapshot (repeatable read) and written as JSON lines. Generated columns, such as
search vectors, are left out; the database computes them again. No extra tool is needed.

**Encrypted with a key from the master key.** The lines are gzipped and encrypted with
AES-256-GCM. The key is derived per backup with HKDF-SHA256 from `MASTER_KEY` and a random salt.
The file starts with a short plain header (format version, time, number of migrations, salt,
IV). The header is authenticated, so neither it nor the content can be changed unnoticed. The
stored provider keys inside were already encrypted with the master key. One secret, the master
key, is enough to read a backup; without it nobody can.

**Checked by a real restore.** After each backup the server creates a scratch database next to
the real one, applies the migrations and restores the backup into it. It then compares the row
counts per table with the counts the backup recorded, and drops the scratch database. Only then
is the backup "Restore checked". A wrong key, a changed byte or a missing table makes it
"Failed", with the reason.

**Restoring is a deliberate act.** `pnpm backup restore <file>` restores into the database in
`DATABASE_URL`. It applies the migrations first and refuses a database that holds any data. It
works in one transaction: a failure leaves the database empty. Rows that refer to each other go
in table by table in reference order; where the database user may, foreign-key checks wait until
the end. Columns added since the backup get their defaults, and columns that no longer exist are
skipped. A backup made by a newer version is refused.

**Scheduled and pruned.** Settings → Backups offers off, daily (the default) or weekly, and how
many to keep (default 7). The server looks every 10 minutes whether one is due. The oldest are
removed beyond the number to keep, but never the newest backup that passed its check. Files go
to `BACKUP_DIR` (default `~/.acc/backups`) and can be downloaded, so a copy can be kept on
another disk. Creating, checking, downloading and changing the settings are audited
(`backup.*`).

## Alternatives considered

- **`pg_dump` / `pg_restore`:** the standard tools, but not always installed next to the server,
  and their output would still need encryption and a check. Possible later as a second format.
- **Point-in-time recovery (WAL archiving):** finer recovery points, but it needs server
  configuration that a local Docker database does not have. Fits the self-hosted deployment
  milestone better.
- **A separate backup passphrase:** one more secret to lose. The master key must be kept anyway,
  because without it the stored keys are unreadable.

## Consequences

- Losing the computer's disk loses nothing once a backup and the master key are kept elsewhere.
  Settings and README say so plainly.
- A restore holds all rows of a backup in memory before writing them. That is fine for a personal
  database; very large databases will need streaming (noted for later).
- The check needs the right to create databases. In the Docker setup the database user has it;
  elsewhere the check fails with that reason, and the backup does not count.
