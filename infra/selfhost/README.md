# Self-hosting the Command Center

Run the Command Center on a home server or a VPS with Docker, instead of on your own computer
(Phase 6 · M39, TDR 0045). Your computers connect to it with the agent and the voice satellite
as before. Needs Docker with Compose and about 2 GB of memory.

## First start

From the repository folder:

```bash
node scripts/selfhost.mjs init                               # creates infra/selfhost/.env
docker compose -f infra/selfhost/compose.yml up -d --build --wait db
docker compose -f infra/selfhost/compose.yml run --rm server migrate
docker compose -f infra/selfhost/compose.yml up -d
```

Open http://localhost:3000 on the server itself (from another computer: `ssh -L
3000:localhost:3000 <server>` and open it there) and create your account. Keep a copy of
`MASTER_KEY` from `infra/selfhost/.env` somewhere safe, away from the server. Without it,
stored keys and backups cannot be read.

The app is reachable only from the server itself until you add HTTPS. The database has no open
port at all.

## HTTPS (reach it from elsewhere)

Point a domain name at the server and open ports 80 and 443. Then set these in
`infra/selfhost/.env`:

```bash
ACC_DOMAIN=acc.example.org
ACC_ORIGIN=https://acc.example.org
TRUST_PROXY=true
```

Start with the `https` profile:

```bash
docker compose -f infra/selfhost/compose.yml --profile https up -d
```

Caddy gets and renews the certificate. Sign-in cookies are then only sent over HTTPS.

To pair a computer, use the https address: `pnpm agent pair https://acc.example.org <code>`.

## Backups

Backups run every day into the `backups` volume (Settings → Backups), and each one is checked by
a restore. Download one now and then, or copy the volume elsewhere. From the command line:

```bash
docker compose -f infra/selfhost/compose.yml exec server node infra/docker-entrypoint.mjs backup create
```

To restore into a new database:

```bash
docker compose -f infra/selfhost/compose.yml exec db psql -U acc -d acc -c "create database acc_restored"
docker compose -f infra/selfhost/compose.yml run --rm \
  -e DATABASE_URL=postgres://acc:<POSTGRES_PASSWORD>@db:5432/acc_restored \
  server backup restore /backups/<file>.accbak
```

Then point `DATABASE_URL` at it, or rename the databases.

## Updating

Updates never change the database on their own. Database changes (migrations) are a step you
take, after a backup:

```bash
git pull
docker compose -f infra/selfhost/compose.yml exec server node infra/docker-entrypoint.mjs backup create
docker compose -f infra/selfhost/compose.yml build server
docker compose -f infra/selfhost/compose.yml run --rm server migrate
docker compose -f infra/selfhost/compose.yml up -d
```

If something goes wrong, check out the previous version, build it again and restore the backup.

## What runs where

| Service | What                                       | Reachable                                 |
| ------- | ------------------------------------------ | ----------------------------------------- |
| server  | the Command Center and the web app         | 127.0.0.1:3000 on the server (`ACC_PORT`) |
| db      | PostgreSQL with pgvector, data in a volume | only from the server container            |
| caddy   | HTTPS proxy (only with `--profile https`)  | ports 80 and 443                          |

Local AI (Ollama) and the desktop, folder and MCP tools stay on your own computers, through the
agent.
