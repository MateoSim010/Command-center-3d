import { BACKUP_SCHEDULES, type Backup, type BackupSchedule } from '@acc/contracts';
import { Download, HardDriveDownload } from 'lucide-react';
import { useId } from 'react';
import { useBackups, useCreateBackup, useUpdateBackupSettings } from '../api/backups.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

const SCHEDULE_LABEL: Record<BackupSchedule, MessageKey> = {
  off: 'backups.schedule.off',
  daily: 'backups.schedule.daily',
  weekly: 'backups.schedule.weekly',
};

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function Status({ backup: b }: { backup: Backup }) {
  const t = useT();
  if (b.status === 'checking') {
    return <span className="text-xs text-muted">{t('backups.checking')}</span>;
  }
  if (b.status === 'verified') {
    return (
      <span className="rounded-full border border-ok/40 px-2 py-px text-xs text-ok">
        {t('backups.verified')}
      </span>
    );
  }
  return (
    <span className="rounded-full border border-danger/40 px-2 py-px text-xs text-danger">
      {t('backups.failed')}
    </span>
  );
}

/** Settings card: encrypted backups of the database, each checked by a restore (M37). */
export function BackupsCard() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const list = useBackups();
  const create = useCreateBackup();
  const update = useUpdateBackupSettings();
  const scheduleId = useId();
  const keepId = useId();
  const data = list.data;

  return (
    <Card>
      <section aria-label={t('backups.title')}>
        <h2 className="font-medium">{t('backups.title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('backups.hint')}</p>
        {data && !data.available ? (
          <p className="mt-3 text-sm text-faint">{t('backups.unavailable')}</p>
        ) : data ? (
          <>
            <p className="mt-2 break-all text-xs text-faint">
              {t('backups.folder')} <span className="font-mono">{data.folder}</span>
            </p>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={scheduleId} className="text-sm text-muted">
                  {t('backups.schedule')}
                </label>
                <select
                  id={scheduleId}
                  value={data.settings.schedule}
                  onChange={(e) => update.mutate({ schedule: e.target.value as BackupSchedule })}
                  className="rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none"
                >
                  {BACKUP_SCHEDULES.map((s) => (
                    <option key={s} value={s}>
                      {t(SCHEDULE_LABEL[s])}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={keepId} className="text-sm text-muted">
                  {t('backups.keep')}
                </label>
                <select
                  id={keepId}
                  value={data.settings.keep}
                  onChange={(e) => update.mutate({ keep: Number(e.target.value) })}
                  className="rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none"
                >
                  {[...new Set([1, 3, 7, 14, 30, data.settings.keep])]
                    .sort((a, b) => a - b)
                    .map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                </select>
              </div>
              <Button
                variant="ghost"
                disabled={create.isPending || data.running}
                onClick={() => create.mutate()}
              >
                <HardDriveDownload className="size-4" aria-hidden />
                {data.running ? t('backups.running') : t('backups.now')}
              </Button>
            </div>
            <FormError message={errorText(create.error ?? update.error)} />
            {data.backups.length === 0 ? (
              <p className="mt-4 text-sm text-faint">{t('backups.none')}</p>
            ) : (
              <ul className="mt-4 flex flex-col gap-2" aria-label={t('backups.list')}>
                {data.backups.map((b) => (
                  <li
                    key={b.name}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        {relativeTime(b.createdAt, new Date(), language)}{' '}
                        <span className="text-xs text-faint">· {size(b.sizeBytes)}</span>
                        {b.rows !== null && (
                          <span className="text-xs text-faint">
                            {' '}
                            · {t('backups.rows', { rows: b.rows, tables: b.tables ?? 0 })}
                          </span>
                        )}
                      </p>
                      {b.error && <p className="text-xs text-danger">{b.error}</p>}
                    </div>
                    <Status backup={b} />
                    <a
                      href={`/api/v1/backups/${b.name}/download`}
                      download
                      className="flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-xs hover:bg-raised"
                      aria-label={t('backups.download', { name: b.name })}
                    >
                      <Download className="size-3.5" aria-hidden /> {t('backups.downloadShort')}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-4 text-sm text-muted">
              <summary className="cursor-pointer">{t('backups.restoreTitle')}</summary>
              <p className="mt-2">{t('backups.restoreHint')}</p>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-bg p-2 font-mono text-xs">
                pnpm backup restore &lt;file&gt;
              </pre>
            </details>
          </>
        ) : null}
      </section>
    </Card>
  );
}
