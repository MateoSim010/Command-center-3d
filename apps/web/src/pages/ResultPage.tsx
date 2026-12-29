import { TEXT_RESULT_KINDS, type ResultVersion } from '@acc/contracts';
import { CheckCircle2, Download, Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useProjects } from '../api/projects.js';
import {
  contentUrl,
  useApproveResult,
  useDeleteResult,
  useEditResult,
  useResult,
  useUpdateResult,
} from '../api/results.js';
import { ResultCompare, ResultPreview } from '../components/ResultPreview.js';
import { Button, Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { kindLabel } from './ResultsPage.js';

function sourceText(t: ReturnType<typeof useT>, v: ResultVersion) {
  switch (v.source.type) {
    case 'message':
      return t('results.from.message', { label: v.source.label });
    case 'run':
      return t('results.from.run', { label: v.source.label });
    case 'research':
      return t('results.from.research', { label: v.source.label });
    case 'file':
      return t('results.from.file', { label: v.source.label, device: v.file?.deviceName ?? '' });
    default:
      return t('results.from.edit');
  }
}

/** One result: preview per kind, versions, compare, approve, edit and export (spec §18). */
export function ResultPage() {
  const { id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const { language } = usePreferences();
  const result = useResult(id);
  const projects = useProjects();
  const approve = useApproveResult(id);
  const edit = useEditResult(id);
  const update = useUpdateResult(id);
  const remove = useDeleteResult();
  const [chosen, setChosen] = useState<number | null>(null);
  const [compareWith, setCompareWith] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ content: string; note: string } | null>(null);
  const r = result.data;
  if (!r) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <FormError message={errorText(result.error)} />
      </div>
    );
  }
  const current = r.history.find((v) => v.version === chosen) ?? r.history[0]!;
  const other = compareWith === null ? null : r.history.find((v) => v.version === compareWith);
  const isText = TEXT_RESULT_KINDS.includes(r.kind);
  const editable = r.origin === 'generated' && isText;

  const saveEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    edit.mutate(
      { content: editing.content, ...(editing.note && { note: editing.note }) },
      {
        onSuccess: (res) => {
          setEditing(null);
          setChosen(res.history[0]!.version);
        },
      },
    );
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <Link to="/results" className="text-xs text-faint hover:text-fg">
        {t('results.back')}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold">{r.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {t(kindLabel(r.kind))} ·{' '}
            {t(
              r.origin === 'generated'
                ? editable
                  ? 'results.generatedEditable'
                  : 'results.generated'
                : 'results.inputReadOnly',
            )}
          </p>
        </div>
        <label className="flex flex-col gap-1 text-xs text-muted">
          {t('results.project')}
          <select
            className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
            value={r.projectId ?? ''}
            onChange={(e) => update.mutate({ projectId: e.target.value || null })}
          >
            <option value="">{t('results.noProject')}</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <Card className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">
              {t('results.versionN', { version: current.version })}
              {current.approvedAt && (
                <span className="ml-2 inline-flex items-center gap-1 text-xs text-ok">
                  <CheckCircle2 className="size-3.5" aria-hidden /> {t('results.approved')}
                </span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                className="px-2.5 py-1.5 text-xs"
                disabled={approve.isPending}
                onClick={() =>
                  approve.mutate({ version: current.version, approved: !current.approvedAt })
                }
              >
                <CheckCircle2 className="size-3.5" aria-hidden />
                {t(current.approvedAt ? 'results.unapprove' : 'results.approve')}
              </Button>
              <a
                href={contentUrl(r.id, current.version)}
                download
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-xs hover:border-accent"
              >
                <Download className="size-3.5" aria-hidden /> {t('results.download')}
              </a>
              {editable && !editing && (
                <Button
                  variant="ghost"
                  className="px-2.5 py-1.5 text-xs"
                  onClick={() => setEditing({ content: current.content ?? '', note: '' })}
                >
                  <Pencil className="size-3.5" aria-hidden /> {t('results.edit')}
                </Button>
              )}
            </div>
          </div>
          <p className="mb-3 text-xs text-faint">
            {sourceText(t, current)} · {relativeTime(current.createdAt, new Date(), language)}
            {current.note && ` · ${current.note}`}
          </p>
          <FormError message={errorText(approve.error ?? update.error)} />

          {editing ? (
            <form
              onSubmit={saveEdit}
              className="flex flex-col gap-2"
              aria-label={t('results.edit')}
            >
              <label className="text-xs text-muted" htmlFor="result-content">
                {t('results.content')}
              </label>
              <textarea
                id="result-content"
                className="min-h-72 w-full rounded-lg border border-line bg-bg p-3 font-mono text-xs"
                value={editing.content}
                onChange={(e) => setEditing({ ...editing, content: e.target.value })}
              />
              <input
                aria-label={t('results.note')}
                placeholder={t('results.note')}
                maxLength={500}
                className="rounded-lg border border-line bg-bg px-3 py-2 text-sm"
                value={editing.note}
                onChange={(e) => setEditing({ ...editing, note: e.target.value })}
              />
              <div className="flex gap-2">
                <Button type="submit" disabled={edit.isPending}>
                  {t('results.saveVersion')}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  {t('results.cancel')}
                </Button>
              </div>
              <FormError message={errorText(edit.error)} />
            </form>
          ) : other && isText && current.content !== null && other.content !== null ? (
            <div>
              <p className="mb-2 text-xs text-muted">
                {t('results.comparing', { from: other.version, to: current.version })}
              </p>
              <ResultCompare before={other.content} after={current.content} />
            </div>
          ) : (
            <div data-testid="result-preview">
              <ResultPreview result={r} version={current} />
            </div>
          )}
        </Card>

        <Card>
          <h2 className="text-sm font-medium">{t('results.versions')}</h2>
          <ul className="mt-2 flex flex-col gap-1" aria-label={t('results.versions')}>
            {r.history.map((v) => (
              <li key={v.version}>
                <button
                  type="button"
                  aria-current={v.version === current.version ? 'true' : undefined}
                  onClick={() => {
                    setChosen(v.version);
                    setCompareWith(null);
                    setEditing(null);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-raised ${
                    v.version === current.version ? 'bg-raised' : ''
                  }`}
                >
                  <span>
                    {t('results.versionN', { version: v.version })}
                    <span className="block text-xs text-faint">
                      {relativeTime(v.createdAt, new Date(), language)}
                    </span>
                  </span>
                  {v.approvedAt && (
                    <CheckCircle2 className="size-4 text-ok" aria-label={t('results.approved')} />
                  )}
                </button>
              </li>
            ))}
          </ul>
          {isText && r.history.length > 1 && (
            <label className="mt-3 flex flex-col gap-1 text-xs text-muted">
              {t('results.compareWith')}
              <select
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
                value={compareWith ?? ''}
                onChange={(e) => {
                  setEditing(null);
                  setCompareWith(e.target.value ? Number(e.target.value) : null);
                }}
              >
                <option value="">{t('results.noCompare')}</option>
                {r.history
                  .filter((v) => v.version !== current.version)
                  .map((v) => (
                    <option key={v.version} value={v.version}>
                      {t('results.versionN', { version: v.version })}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <div className="mt-4 border-t border-line pt-3">
            <Button
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(t('results.confirmDelete', { title: r.title }))) {
                  remove.mutate(r.id, { onSuccess: () => void navigate('/results') });
                }
              }}
            >
              <Trash2 className="size-3.5" aria-hidden /> {t('results.delete')}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
