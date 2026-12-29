import type { ResultSource } from '@acc/contracts';
import { BookmarkPlus, Check } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useResults, useSaveResult } from '../api/results.js';
import { useErrorText, useT } from '../i18n/index.js';

/**
 * "Save as result" (M45): keeps a reply, a run's answer, research or a file as a result, new or
 * as the next version of an existing one. The server reads the content from the source itself.
 */
export function SaveResult({
  source,
  projectId,
  className = '',
}: {
  source: ResultSource;
  /** Results of this project are offered for "new version of". */
  projectId?: string | null;
  className?: string;
}) {
  const t = useT();
  const errorText = useErrorText();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const save = useSaveResult();
  const existing = useResults(projectId ? { projectId } : {});
  const saved = save.data;

  if (saved) {
    return (
      <span className={`flex items-center gap-1 text-xs text-faint ${className}`} role="status">
        <Check className="size-3.5" aria-hidden />
        {t('results.saved', { version: saved.history[0]?.version ?? 1 })}{' '}
        <Link to={`/results/${saved.id}`} className="text-accent hover:underline">
          {t('results.open')}
        </Link>
      </span>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        className={`flex items-center gap-1 text-xs text-faint hover:text-muted ${className}`}
        onClick={() => setOpen(true)}
      >
        <BookmarkPlus className="size-3.5" aria-hidden /> {t('results.save')}
      </button>
    );
  }
  return (
    <div className={`flex flex-wrap items-center gap-2 text-xs ${className}`}>
      <label htmlFor={id} className="sr-only">
        {t('results.saveAs')}
      </label>
      <select
        id={id}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        className="max-w-56 rounded-lg border border-line bg-bg px-2 py-1 text-xs"
      >
        <option value="">{t('results.newResult')}</option>
        {(existing.data ?? []).map((r) => (
          <option key={r.id} value={r.id}>
            {t('results.versionOf', { title: r.title })}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={save.isPending}
        className="rounded-lg border border-line px-2 py-1 hover:border-accent"
        onClick={() => save.mutate({ source, ...(target && { resultId: target }) })}
      >
        {t('results.saveButton')}
      </button>
      <button type="button" className="text-faint hover:text-muted" onClick={() => setOpen(false)}>
        {t('results.cancel')}
      </button>
      {save.error && (
        <span role="alert" className="w-full text-danger">
          {errorText(save.error)}
        </span>
      )}
    </div>
  );
}
