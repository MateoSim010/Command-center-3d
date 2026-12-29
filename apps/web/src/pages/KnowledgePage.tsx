import { SNIPPET_MARK } from '@acc/contracts';
import { BookOpen, Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useKnowledgeSearch } from '../api/knowledge.js';
import { useProjects } from '../api/projects.js';
import { FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';

/** Renders a search snippet, highlighting the parts between the server's markers. */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(SNIPPET_MARK.start);
  return (
    <>
      {parts.map((part, i) => {
        if (i === 0) return <span key={i}>{part}</span>;
        const [hit = '', rest = ''] = part.split(SNIPPET_MARK.end);
        return (
          <span key={i}>
            <mark className="rounded bg-accent/25 px-0.5 text-fg">{hit}</mark>
            {rest}
          </span>
        );
      })}
    </>
  );
}

export const notePath = (resourceId: string, path: string) =>
  `/knowledge/${resourceId}?${new URLSearchParams({ path }).toString()}`;

/** Search across indexed notes from linked resources (spec §6.5). */
export function KnowledgePage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const projects = useProjects();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const projectId = params.get('project');
  const [draft, setDraft] = useState(q);
  const results = useKnowledgeSearch(q, projectId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams(params);
    if (draft.trim()) next.set('q', draft.trim());
    else next.delete('q');
    setParams(next);
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{t('knowledge.title')}</h1>
        <p className="mt-1 text-sm text-muted">{t('knowledge.intro')}</p>
      </div>

      <form onSubmit={submit} className="flex flex-wrap gap-2" role="search">
        <div className="relative min-w-60 flex-1">
          <Search className="absolute top-2.5 left-3 size-4 text-faint" aria-hidden />
          <input
            type="search"
            aria-label={t('knowledge.search')}
            placeholder={t('knowledge.searchPlaceholder')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="w-full rounded-lg border border-line bg-bg py-2 pr-3 pl-9 text-sm focus:border-accent focus:outline-none"
          />
        </div>
        <select
          aria-label={t('knowledge.scope')}
          value={projectId ?? ''}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set('project', e.target.value);
            else next.delete('project');
            setParams(next);
          }}
          className="rounded-lg border border-line bg-bg px-2 py-2 text-sm focus:border-accent focus:outline-none"
        >
          <option value="">{t('knowledge.allProjects')}</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </form>

      <FormError message={errorText(results.error)} />
      {!q && <p className="text-sm text-faint">{t('knowledge.hint')}</p>}
      {q && results.data?.length === 0 && (
        <p className="text-sm text-faint">{t('knowledge.noResults', { q })}</p>
      )}
      <ol aria-label={t('knowledge.results')} className="flex flex-col gap-2">
        {results.data?.map((hit) => (
          <li key={`${hit.resourceId}/${hit.path}`}>
            <Link
              to={notePath(hit.resourceId, hit.path)}
              className="block rounded-xl border border-line p-4 hover:border-accent/60 hover:bg-raised"
            >
              <p className="flex items-center gap-2 text-sm font-medium">
                <BookOpen className="size-4 shrink-0 text-accent" aria-hidden />
                {hit.title}
                {hit.match === 'meaning' && (
                  <span className="rounded-full border border-line px-2 py-0.5 text-xs font-normal text-faint">
                    {t('knowledge.byMeaning')}
                  </span>
                )}
              </p>
              <p className="mt-1 text-sm text-muted">
                <Snippet text={hit.snippet} />
              </p>
              <p className="mt-2 text-xs text-faint">
                {hit.projectName} · {hit.resourceLabel} ·{' '}
                <span className="font-mono">{hit.path}</span> ·{' '}
                {relativeTime(hit.modifiedAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
