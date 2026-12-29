import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BACKUP_FILE_PATTERN,
  type Backup,
  type BackupSettings,
  type ListBackupsResponse,
  updateBackupSettingsRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { createBackup, verifyBackup } from '@acc/db/backup';
import { eq } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';

const { backupSettings } = schema;

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { schedule: 'daily', keep: 7 };
const PERIOD_MS = { daily: 24 * 60 * 60 * 1000, weekly: 7 * 24 * 60 * 60 * 1000 } as const;

interface Check {
  status: Backup['status'];
  checkedAt: string | null;
  tables: number | null;
  rows: number | null;
  error: string | null;
}

const unavailable = () =>
  new AppError(
    503,
    'backups_unavailable',
    'Backups are not set up on this server (BACKUP_DIR and DATABASE_URL)',
  );

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** "acc-backup-20261223-061500.accbak" → its time. */
const timeOf = (name: string) => {
  const m = /^acc-backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name)!;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
};

export type BackupService = ReturnType<typeof createBackupService>;

/**
 * Backups (Phase 6 · M37, TDR 0043): made by hand or on a schedule, each checked by restoring it
 * into a scratch database; old ones removed beyond the number to keep.
 */
export function createBackupService(deps: {
  db: Database;
  audit: AuditService;
  masterKey: string;
  /** Unset: backups are not available on this server. */
  target?: { dir: string; databaseUrl: string } | undefined;
  /** Calls the live stream: the owner's backups changed. */
  notify?: (ownerId: string) => void;
}) {
  const { db, audit, target } = deps;
  let running: Promise<unknown> | null = null;

  const checkFile = (name: string) => join(target!.dir, name.replace(/\.accbak$/, '.check.json'));

  async function settings(ownerId: string): Promise<BackupSettings> {
    const [row] = await db
      .select({ schedule: backupSettings.schedule, keep: backupSettings.keep })
      .from(backupSettings)
      .where(eq(backupSettings.ownerId, ownerId))
      .limit(1);
    return row ?? DEFAULT_BACKUP_SETTINGS;
  }

  async function readCheck(name: string): Promise<Check> {
    try {
      return JSON.parse(await readFile(checkFile(name), 'utf8')) as Check;
    } catch {
      return { status: 'failed', checkedAt: null, tables: null, rows: null, error: 'Not checked' };
    }
  }

  async function backups(): Promise<Backup[]> {
    if (!target) return [];
    const names = (await readdir(target.dir).catch(() => [] as string[]))
      .filter((n) => BACKUP_FILE_PATTERN.test(n))
      .sort()
      .reverse();
    return Promise.all(
      names.map(async (name) => {
        const [info, check] = await Promise.all([stat(join(target.dir, name)), readCheck(name)]);
        return {
          name,
          createdAt: timeOf(name).toISOString(),
          sizeBytes: info.size,
          ...check,
        };
      }),
    );
  }

  async function list(ownerId: string): Promise<ListBackupsResponse> {
    return {
      available: Boolean(target),
      folder: target?.dir ?? null,
      running: running !== null,
      settings: await settings(ownerId),
      backups: await backups(),
    };
  }

  async function updateSettings(ownerId: string, input: unknown): Promise<BackupSettings> {
    const changes = updateBackupSettingsRequestSchema.parse(input);
    const current = await settings(ownerId);
    const next: BackupSettings = {
      schedule: changes.schedule ?? current.schedule,
      keep: changes.keep ?? current.keep,
    };
    await db
      .insert(backupSettings)
      .values({ ownerId, ...next })
      .onConflictDoUpdate({
        target: backupSettings.ownerId,
        set: { ...next, updatedAt: new Date() },
      });
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'backup.settings',
      metadata: changes,
    });
    await prune(next.keep);
    return next;
  }

  /** Removes the oldest beyond `keep`, never the newest checked one. */
  async function prune(keep: number) {
    const all = await backups();
    const newestGood = all.find((b) => b.status === 'verified')?.name;
    const kept = new Set(all.slice(0, keep).map((b) => b.name));
    if (newestGood) kept.add(newestGood);
    for (const b of all) {
      if (kept.has(b.name) || b.status === 'checking') continue;
      await rm(join(target!.dir, b.name), { force: true });
      await rm(checkFile(b.name), { force: true });
    }
  }

  /** Checks a backup by restoring it; the result is stored next to the file. */
  async function check(ownerId: string, name: string, actor: 'user' | 'system') {
    let result: Check;
    try {
      const summary = await verifyBackup(
        target!.databaseUrl,
        deps.masterKey,
        join(target!.dir, name),
      );
      result = {
        status: 'verified',
        checkedAt: new Date().toISOString(),
        tables: summary.tables,
        rows: summary.rows,
        error: null,
      };
    } catch (error) {
      result = {
        status: 'failed',
        checkedAt: new Date().toISOString(),
        tables: null,
        rows: null,
        error: (error instanceof Error ? error.message : 'unknown error').slice(0, 500),
      };
    }
    await writeFile(checkFile(name), JSON.stringify(result));
    await audit.record({
      actorType: actor,
      actorId: actor === 'user' ? ownerId : null,
      ownerId,
      action: 'backup.check',
      targetType: 'backup',
      metadata: { name, status: result.status, ...(result.error && { error: result.error }) },
    });
    if (result.status === 'verified') await prune((await settings(ownerId)).keep);
    deps.notify?.(ownerId);
    return result;
  }

  /**
   * Writes a backup now. Resolves once the file is written; the restore check goes on after
   * that and `done` resolves when it finished.
   */
  async function create(
    ownerId: string,
    actor: 'user' | 'system' = 'user',
  ): Promise<{ backup: Backup; done: Promise<unknown> }> {
    if (!target) throw unavailable();
    if (running) throw new AppError(409, 'backup_running', 'A backup is being made already');
    let release: () => void = () => {};
    running = new Promise<void>((r) => (release = r));
    try {
      await mkdir(target.dir, { recursive: true });
      const name = `acc-backup-${stamp(new Date())}.accbak`;
      const file = join(target.dir, name);
      const { summary } = await createBackup(target.databaseUrl, deps.masterKey, file);
      const pending: Check = {
        status: 'checking',
        checkedAt: null,
        tables: summary.tables,
        rows: summary.rows,
        error: null,
      };
      await writeFile(checkFile(name), JSON.stringify(pending));
      await audit.record({
        actorType: actor,
        actorId: actor === 'user' ? ownerId : null,
        ownerId,
        action: 'backup.create',
        targetType: 'backup',
        metadata: { name, tables: summary.tables, rows: summary.rows },
      });
      deps.notify?.(ownerId);
      const done = check(ownerId, name, actor).finally(() => {
        running = null;
        release();
      });
      const info = await stat(file);
      return {
        backup: {
          name,
          createdAt: timeOf(name).toISOString(),
          sizeBytes: info.size,
          ...pending,
        },
        done,
      };
    } catch (error) {
      running = null;
      release();
      if (error instanceof AppError) throw error;
      throw new AppError(
        500,
        'backup_failed',
        `The backup failed: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 300)}`,
      );
    }
  }

  /** The file, for downloading. Names are checked against the pattern, so no path escapes. */
  async function file(ownerId: string, name: string) {
    if (!target) throw unavailable();
    if (!BACKUP_FILE_PATTERN.test(name)) throw new AppError(404, 'not_found', 'Backup not found');
    const path = join(target.dir, name);
    const info = await stat(path).catch(() => null);
    if (!info) throw new AppError(404, 'not_found', 'Backup not found');
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'backup.download',
      targetType: 'backup',
      metadata: { name },
    });
    return { size: info.size, stream: createReadStream(path) };
  }

  /** Makes a backup for each owner whose schedule is due. */
  async function runDue(now = new Date()): Promise<number> {
    if (!target || running) return 0;
    const owners = await db.select().from(backupSettings);
    const users = await db.select({ id: schema.users.id }).from(schema.users);
    // Owners who never opened the settings get the default schedule.
    const plans = users.map((u) => {
      const s = owners.find((o) => o.ownerId === u.id);
      return { ownerId: u.id, schedule: s ? s.schedule : DEFAULT_BACKUP_SETTINGS.schedule };
    });
    const last = (await backups()).find((b) => b.status !== 'failed');
    let made = 0;
    for (const p of plans) {
      if (p.schedule === 'off') continue;
      if (last && now.getTime() - Date.parse(last.createdAt) < PERIOD_MS[p.schedule]) continue;
      const { done } = await create(p.ownerId, 'system');
      await done;
      made += 1;
      break; // One backup covers the whole database.
    }
    return made;
  }

  return { list, updateSettings, create, file, runDue };
}
