import { RESULT_KINDS, type ResultKind, type ResultSummary } from '@acc/contracts';
import {
  Box,
  CheckCircle2,
  Code2,
  File,
  FileText,
  Image,
  type LucideIcon,
  Network,
  BarChart3,
  Shapes,
  Table2,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useProjects } from '../api/projects.js';
import { useResults } from '../api/results.js';
import { Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

export const KIND_ICON: Record<ResultKind, LucideIcon> = {
  document: FileText,
  code: Code2,
  table: Table2,
  chart: BarChart3,
  diagram: Network,
  scene: Shapes,
  image: Image,
  pdf: FileText,
  model: Box,
  file: File,
};
export const kindLabel = (k: ResultKind) => `results.kind.${k}` as MessageKey;

/** One result in a list: title, kind, origin, versions and approval. */
export function ResultItem({ r }: { r: ResultSummary }) {
  const t = useT();
  const { language } = usePreferences();
  const Icon = KIND_ICON[r.kind];
  return (
    <Link
      to={`/results/${r.id}`}
      className="flex items-start gap-3 rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
      data-testid="result-item"
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm">{r.title}</p>
        <p className="mt-0.5 text-xs text-faint">
          {t(kindLabel(r.kind))} ·{' '}
          {t(r.origin === 'generated' ? 'results.generated' : 'results.input')}
          {r.projectName && ` · ${r.projectName}`} ·{' '}
          {t('results.versionCount', { count: r.versions })} ·{' '}
          {relativeTime(r.updatedAt, new Date(), language)}
        </p>
      </div>
      {r.approvedVersion !== null && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-ok">
          <CheckCircle2 className="size-3.5" aria-hidden />
          {t('results.approvedShort', { version: r.approvedVersion })}
        </span>
      )}
    </Link>
  );
}

/** Result workspace (Phase 7 · M45, spec §18): everything kept, by project and kind. */
export function ResultsPage() {
  const t = useT();
  const errorText = useErrorText();
  const projects = useProjects();
  const [params] = useSearchParams();
  const [projectId, setProjectId] = useState(params.get('project') ?? '');
  const [kind, setKind] = useState('');
  const list = useResults({ ...(projectId && { projectId }), ...(kind && { kind }) });
  const select = 'rounded-lg border border-line bg-bg px-3 py-2 text-sm';

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.results')}</h1>
        <p className="mt-1 text-sm text-muted">{t('results.intro')}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('results.project')}
          <select
            className={select}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">{t('results.allProjects')}</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('results.kind')}
          <select className={select} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t('results.allKinds')}</option>
            {RESULT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(kindLabel(k))}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Card>
        <FormError message={errorText(list.error)} />
        {list.data?.length === 0 && <p className="text-sm text-faint">{t('results.none')}</p>}
        <ul className="flex flex-col gap-2" aria-label={t('nav.results')}>
          {list.data?.map((r) => (
            <li key={r.id}>
              <ResultItem r={r} />
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
