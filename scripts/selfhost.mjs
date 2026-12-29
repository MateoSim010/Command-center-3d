#!/usr/bin/env node
/**
 * Self-hosting helper (Phase 6 · M39, TDR 0045). Plain Node, no dependencies.
 *
 *   node scripts/selfhost.mjs init    create infra/selfhost/.env with a new master key and
 *                                     database password (never overwrites an existing file)
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../infra/selfhost');
const ENV = path.join(DIR, '.env');

if (process.argv[2] !== 'init') {
  console.log('Usage: node scripts/selfhost.mjs init');
  process.exit(process.argv[2] ? 1 : 0);
}
if (existsSync(ENV)) {
  console.log(`${ENV} exists already; nothing changed.`);
  process.exit(0);
}
const text = readFileSync(path.join(DIR, '.env.example'), 'utf8')
  .replace(/^MASTER_KEY=$/m, `MASTER_KEY=${randomBytes(32).toString('base64')}`)
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${randomBytes(24).toString('base64url')}`);
writeFileSync(ENV, text, { mode: 0o600 });
console.log(`Created ${ENV} with a new master key and database password.`);
console.log('Keep a copy of MASTER_KEY somewhere safe: without it, backups cannot be read.');
