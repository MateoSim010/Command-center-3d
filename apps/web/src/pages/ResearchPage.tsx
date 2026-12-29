import {
  RESEARCH_KINDS,
  RUN_LIMITS,
  type ResearchKind,
  SEARCH_PROVIDERS,
  type SearchProvider,
} from '@acc/contracts';
import { Play, Telescope } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useProjects } from '../api/projects.js';
import {
  useMonitors,
  useRemoveSearchSettings,
  useResearchList,
  useSearchSettings,
  useSetSearchSettings,
  useStartResearch,
  useStopMonitor,
} from '../api/research.js';
import { RunStatusBadge } from '../components/agents.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

export const KIND_LABEL: Record<ResearchKind, MessageKey> = {
  general: 'research.kind.general',
  scientific: 'research.kind.scientific',
  technical: 'research.kind.technical',
  market: 'research.kind.market',
  product: 'research.kind.product',
  fact_check: 'research.kind.fact_check',
};

const PROVIDER_LABEL: Record<SearchProvider, MessageKey> = {
  searxng: 'research.provider.searxng',
  brave: 'research.provider.brave',
  tavily: 'research.provider.tavily',
};

/** The owner's search service: SearXNG of their own, or Brave or Tavily with a key. */
function SearchServiceCard() {
  const t = useT();
  const errorText = useErrorText();
  const settings = useSearchSettings();
  const save = useSetSearchSettings();
  const remove = useRemoveSearchSettings();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<SearchProvider>('searxng');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');

  const current = settings.data;
  const showForm = editing || current === null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      provider === 'searxng'
        ? { provider, baseUrl: baseUrl.trim() }
        : { provider, apiKey: apiKey.trim() },
      {
        onSuccess: () => {
          setEditing(false);
          setApiKey('');
        },
      },
    );
  };

  return (
    <Card>
      <h2 className="font-medium">{t('research.searchService')}</h2>
      <p className="mt-1 text-sm text-muted">{t('research.searchServiceHint')}</p>
      {settings.isPending ? (
        <p className="mt-3 text-sm text-faint">{t('app.loading')}</p>
      ) : !showForm && current ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words text-sm" data-testid="search-service">
            {t(PROVIDER_LABEL[current.provider])}
            <span className="text-faint">
              {' · '}
              {current.baseUrl ?? t('research.keyEnding', { hint: current.keyHint ?? '' })}
            </span>
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" className="px-2.5 py-1.5" onClick={() => setEditing(true)}>
              {t('research.change')}
            </Button>
            <Button
              variant="ghost"
              className="px-2.5 py-1.5"
              onClick={() => remove.mutate()}
              disabled={remove.isPending}
            >
              {t('research.remove')}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-provider`} className="text-sm text-muted">
              {t('research.provider')}
            </label>
            <select
              id={`${id}-provider`}
              className={fieldClass}
              value={provider}
              onChange={(e) => setProvider(e.target.value as SearchProvider)}
            >
              {SEARCH_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {t(PROVIDER_LABEL[p])}
                </option>
              ))}
            </select>
          </div>
          {provider === 'searxng' ? (
            <TextField
              label={t('research.searxngUrl')}
              hint={t('research.searxngHint')}
              type="url"
              required
              placeholder="http://127.0.0.1:8888"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          ) : (
            <TextField
              label={t('research.apiKey')}
              hint={t(provider === 'brave' ? 'research.braveHint' : 'research.tavilyHint')}
              type="password"
              autoComplete="off"
              required
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          )}
          <p className="text-xs text-faint">{t('research.privacyHint')}</p>
          <FormError message={errorText(save.error)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('research.testing') : t('research.saveService')}
            </Button>
            {current && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                {t('research.cancel')}
              </Button>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}

function StartResearchCard({ ready }: { ready: boolean }) {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const projects = useProjects();
  const start = useStartResearch();
  const id = useId();
  const [question, setQuestion] = useState('');
  const [kind, setKind] = useState<ResearchKind>('general');
  const [projectId, setProjectId] = useState('');
  const [budgetUsd, setBudgetUsd] = useState(1);
  const chosenProject = projectId || projects.data?.[0]?.id || '';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!chosenProject || question.trim().length < 3) return;
    start.mutate(
      { projectId: chosenProject, question: question.trim(), kind, budgetUsd },
      { onSuccess: (r) => void navigate(`/research/${r.id}`) },
    );
  };

  return (
    <Card>
      <h2 className="font-medium">{t('research.new')}</h2>
      {!ready && <p className="mt-1 text-sm text-warn">{t('research.needsService')}</p>}
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-question`} className="text-sm text-muted">
            {t('research.question')}
          </label>
          <textarea
            id={`${id}-question`}
            className={`${fieldClass} min-h-20`}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={t('research.questionPlaceholder')}
            maxLength={4000}
          />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${id}-kind`} className="text-sm text-muted">
              {t('research.kind')}
            </label>
            <select
              id={`${id}-kind`}
              className={fieldClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as ResearchKind)}
            >
              {RESEARCH_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(KIND_LABEL[k])}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2 flex min-w-0 flex-col gap-1.5 sm:order-first sm:col-span-1">
            <label htmlFor={`${id}-project`} className="text-sm text-muted">
              {t('research.project')}
            </label>
            <select
              id={`${id}-project`}
              className={fieldClass}
              value={chosenProject}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <label className="flex min-w-0 flex-col gap-1.5 text-sm text-muted">
            {t('research.budget')}
            <input
              type="number"
              className={fieldClass}
              min={0.01}
              max={RUN_LIMITS.maxBudgetUsd}
              step={0.01}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(Number(e.target.value))}
            />
          </label>
        </div>
        <FormError message={errorText(start.error)} />
        <div>
          <Button
            type="submit"
            disabled={!ready || !chosenProject || question.trim().length < 3 || start.isPending}
          >
            <Play className="size-4" aria-hidden />
            {t('research.start')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Research that repeats on a schedule, with when it runs next. */
function Monitors() {
  const t = useT();
  const { language } = usePreferences();
  const monitors = useMonitors();
  const stop = useStopMonitor();
  if (!monitors.data?.length) return null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-medium">{t('research.monitors')}</h2>
      <ul aria-label={t('research.monitors')} className="flex flex-col gap-2">
        {monitors.data.map((m) => (
          <li
            key={m.id}
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3"
          >
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">
                {m.latestId ? <Link to={`/research/${m.latestId}`}>{m.question}</Link> : m.question}
              </p>
              <p className="text-xs text-faint">
                {t(m.every === 'daily' ? 'research.repeat.daily' : 'research.repeat.weekly')} ·{' '}
                {t('research.nextRun', {
                  when: relativeTime(m.nextRunAt, new Date(), language, 'always'),
                })}
                {' · '}
                {t('research.runCount', { count: m.runs })}
              </p>
              {m.lastError && <p className="mt-1 text-xs text-warn">{m.lastError}</p>}
            </div>
            <Button
              variant="ghost"
              className="px-2.5 py-1.5"
              onClick={() => stop.mutate(m.id)}
              disabled={stop.isPending}
            >
              {t('research.stopRepeating')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResearchList() {
  const t = useT();
  const { language } = usePreferences();
  const list = useResearchList();
  if (list.isPending) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  if (!list.data?.length) return <p className="text-sm text-faint">{t('research.none')}</p>;
  return (
    <ul aria-label={t('research.list')} className="flex flex-col gap-2">
      {list.data.map((r) => (
        <li key={r.id} className="min-w-0">
          <Link
            to={`/research/${r.id}`}
            className="flex flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3 hover:border-accent/60"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 break-words font-medium">{r.report?.title ?? r.question}</p>
              <RunStatusBadge status={r.run.status} />
            </div>
            <p className="text-xs text-faint">
              {t(KIND_LABEL[r.kind])} · {t('research.sourceCount', { count: r.sourceCount })}
              {r.verification &&
                ` · ${t('research.quotesShort', { verified: r.verification.verified, total: r.verification.total })}`}
              {' · '}
              {relativeTime(r.createdAt, new Date(), language)}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Research (Phase 5 · M27): questions answered from the web, with checked quotes. */
export function ResearchPage() {
  const t = useT();
  const settings = useSearchSettings();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Telescope className="size-6 text-accent" aria-hidden />
          {t('research.title')}
        </h1>
        <p className="mt-1 text-sm text-muted">{t('research.intro')}</p>
      </header>
      <StartResearchCard ready={!!settings.data} />
      <SearchServiceCard />
      <Monitors />
      <section className="flex flex-col gap-3">
        <h2 className="font-medium">{t('research.earlier')}</h2>
        <ResearchList />
      </section>
    </div>
  );
}
