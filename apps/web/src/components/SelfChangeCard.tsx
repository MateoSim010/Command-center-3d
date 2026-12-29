import { useSelfStatus, useUpdateSelf } from '../api/self.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Card, FormError } from './ui.js';

/** Settings (M53): which repository is the Command Center's own code, and the merge rule. */
export function SelfChangeCard() {
  const t = useT();
  const errorText = useErrorText();
  const status = useSelfStatus();
  const update = useUpdateSelf();
  const s = status.data;
  if (!s) return null;
  const select = 'rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-fg';
  return (
    <Card>
      <h2 className="font-medium">{t('self.title')}</h2>
      <p className="mt-1 text-sm text-muted">{t('self.intro')}</p>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1.5">
          <span className="text-muted">{t('self.repository')}</span>
          <select
            className={select}
            value={s.config.repositoryId ?? ''}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ repositoryId: e.target.value || null })}
          >
            <option value="">{t('self.repositoryNone')}</option>
            {s.repositories.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} · {r.projectName} ({r.deviceName})
              </option>
            ))}
          </select>
        </label>
        {s.repository && (
          <label className="flex flex-col gap-1.5">
            <span className="text-muted">{t('self.check')}</span>
            <select
              className={select}
              value={s.config.check ?? ''}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ check: e.target.value || null })}
            >
              <option value="">{t('self.checkNone')}</option>
              {[...new Set([...s.checks, ...(s.config.check ? [s.config.check] : [])])].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={s.config.autoMerge}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ autoMerge: e.target.checked })}
          />
          <span>
            {t('self.autoMerge')}
            <span className="block text-xs text-faint">{t('self.autoMergeHint')}</span>
          </span>
        </label>
        <p
          className={`text-xs ${s.ready ? 'text-ok' : 'text-warn'}`}
          role="status"
          data-testid="self-status"
        >
          {s.ready ? t('self.ready') : (s.reason ?? '')}
        </p>
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">{t('self.howTo')}</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>{t('self.step1')}</li>
            <li>
              <code className="break-all">
                pnpm agent allow cc "C:\…\NewProjectAiCommandCenter"
              </code>
              <br />
              <code>pnpm agent git-write cc on</code>
              <br />
              <code className="break-all">
                pnpm agent task add check --folder cc --timeout 1800 -- pnpm run check:self
              </code>
            </li>
            <li>{t('self.step3')}</li>
            <li>{t('self.step4')}</li>
          </ol>
        </details>
        <FormError message={errorText(update.error)} />
      </div>
    </Card>
  );
}
