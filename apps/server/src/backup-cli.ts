import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBackup, restoreBackup, verifyBackup } from '@acc/db/backup';
import { loadConfig } from './config.js';

/**
 * Backups from the command line (Phase 6 · M37, TDR 0043):
 *   pnpm backup create             write a backup and check it
 *   pnpm backup verify <file>      check that a backup restores
 *   pnpm backup restore <file>     restore into DATABASE_URL, which must be a new, empty database
 * The same MASTER_KEY as when the backup was made is needed.
 */

const usage = `Usage:
  pnpm backup create
  pnpm backup verify <file>
  pnpm backup restore <file>    (DATABASE_URL must name a new, empty database)`;

const [command, arg] = process.argv.slice(2);

try {
  if (!command) {
    console.log(usage);
  } else if (command === 'create') {
    const config = loadConfig();
    const dir = config.BACKUP_DIR ?? join(homedir(), '.acc', 'backups');
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const file = join(dir, `acc-backup-${stamp}.accbak`);
    const { summary } = await createBackup(config.DATABASE_URL, config.MASTER_KEY, file);
    console.log(`Written: ${file} (${summary.tables} tables, ${summary.rows} rows). Checking…`);
    await verifyBackup(config.DATABASE_URL, config.MASTER_KEY, file);
    console.log('Checked: a restore of it gave back every row.');
  } else if (command === 'verify' && arg) {
    const config = loadConfig();
    const s = await verifyBackup(config.DATABASE_URL, config.MASTER_KEY, resolve(arg));
    console.log(`Checked: ${s.tables} tables, ${s.rows} rows restored.`);
  } else if (command === 'restore' && arg) {
    const config = loadConfig();
    const s = await restoreBackup(config.DATABASE_URL, config.MASTER_KEY, resolve(arg));
    console.log(`Restored ${s.tables} tables, ${s.rows} rows. Start the Command Center now.`);
  } else {
    console.log(usage);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
