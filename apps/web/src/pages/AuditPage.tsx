import { AUDIT_CATEGORIES, type AuditEvent } from '@acc/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import { type AuditCategory, useAuditEvents } from '../api/audit.js';
import { toCsv } from '../csv.js';
import { Button, FormError } from '../components/ui.js';
import { en } from '../i18n/en.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

/** Metadata shown inline; values are short facts (model, provider, limits), never content. */
function details(event: AuditEvent): string {
  return Object.entries(event.metadata)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(' · ');
}

/** Read-only view of the append-only audit log (spec §9.4). */
export function AuditPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const [category, setCategory] = useState<AuditCategory | null>(null);
  const events = useAuditEvents(category);
  const rows = events.data?.pages.flat() ?? [];
  const dateFormat = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  const label = (action: string) => {
    const key = `audit.action.${action}`;
    return key in en ? t(key as MessageKey) : action;
  };

  /** The rows on screen; more are included once they are loaded. */
  const download = () => {
    const csv = toCsv([
      [t('audit.when'), t('audit.event'), t('audit.details')],
      ...rows.map((e) => [e.createdAt, label(e.action), details(e)]),
    ]);
    // The mark at the start tells a spreadsheet that the text is UTF-8.
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'audit-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 py-10">
      <Link to="/settings" className="text-xs text-faint hover:text-fg">
        {t('audit.back')}
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">{t('audit.title')}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">{t('audit.intro')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="audit-category" className="text-sm text-muted">
          {t('audit.filter')}
        </label>
        <select
          id="audit-category"
          value={category ?? ''}
          onChange={(e) => setCategory((e.target.value || null) as AuditCategory | null)}
          className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-muted focus:border-accent focus:outline-none"
        >
          <option value="">{t('audit.all')}</option>
          {AUDIT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`audit.cat.${c}`)}
            </option>
          ))}
        </select>
        <Button
          variant="ghost"
          className="px-3 py-1.5"
          onClick={download}
          disabled={rows.length === 0}
          aria-describedby="audit-export-hint"
        >
          {t('audit.export')}
        </Button>
        <span id="audit-export-hint" className="text-xs text-faint">
          {t('audit.exportHint')}
        </span>
      </div>

      <FormError message={errorText(events.error)} />
      {events.isPending ? (
        <p className="text-sm text-faint">{t('app.loading')}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-faint">{t('audit.empty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t('audit.title')}>
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="pb-2 font-normal">{t('audit.when')}</th>
                <th className="pb-2 font-normal">{t('audit.event')}</th>
                <th className="pb-2 font-normal">{t('audit.details')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-t border-line align-top" data-action={e.action}>
                  <td className="whitespace-nowrap py-2 pr-4 text-muted">
                    <time dateTime={e.createdAt}>{dateFormat.format(new Date(e.createdAt))}</time>
                  </td>
                  <td className="py-2 pr-4">
                    {label(e.action)}
                    {e.actorType !== 'user' && (
                      <span className="ml-2 text-xs text-faint">({t('audit.system')})</span>
                    )}
                  </td>
                  <td className="break-all py-2 text-xs text-faint">{details(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {events.hasNextPage && (
        <div>
          <Button
            variant="ghost"
            onClick={() => void events.fetchNextPage()}
            disabled={events.isFetchingNextPage}
          >
            {t('audit.loadMore')}
          </Button>
        </div>
      )}
    </div>
  );
}
