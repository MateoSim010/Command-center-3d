import { z } from 'zod';

/**
 * Backups (Phase 6 · M37, spec §12.4): the whole database, encrypted, in a folder on the server.
 * A backup counts only once a restore of it into a scratch database gave back every row.
 */

export const BACKUP_SCHEDULES = ['off', 'daily', 'weekly'] as const;
export type BackupSchedule = (typeof BACKUP_SCHEDULES)[number];

export const BACKUP_STATUSES = ['checking', 'verified', 'failed'] as const;
export type BackupStatus = (typeof BACKUP_STATUSES)[number];

/** Files the server writes: acc-backup-20261223-061500.accbak */
export const BACKUP_FILE_PATTERN = /^acc-backup-\d{8}-\d{6}\.accbak$/;

export const backupSchema = z.object({
  name: z.string().regex(BACKUP_FILE_PATTERN),
  createdAt: z.iso.datetime(),
  sizeBytes: z.number().int().nonnegative(),
  status: z.enum(BACKUP_STATUSES),
  /** When the restore check finished. */
  checkedAt: z.iso.datetime().nullable(),
  tables: z.number().int().nullable(),
  rows: z.number().int().nullable(),
  error: z.string().nullable(),
});
export type Backup = z.infer<typeof backupSchema>;

export const backupSettingsSchema = z.object({
  schedule: z.enum(BACKUP_SCHEDULES),
  /** How many backups to keep; older ones are removed, never the newest checked one. */
  keep: z.number().int().min(1).max(60),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

export const updateBackupSettingsRequestSchema = backupSettingsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const listBackupsResponseSchema = z.object({
  /** False when the server has no backup folder or database address. */
  available: z.boolean(),
  folder: z.string().nullable(),
  running: z.boolean(),
  settings: backupSettingsSchema,
  backups: z.array(backupSchema),
});
export type ListBackupsResponse = z.infer<typeof listBackupsResponseSchema>;

export const backupResponseSchema = z.object({ backup: backupSchema });
