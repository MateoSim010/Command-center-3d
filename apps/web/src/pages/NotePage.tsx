import { Link, useParams, useSearchParams } from 'react-router';
import { useDocument } from '../api/knowledge.js';
import { FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { notePath } from './KnowledgePage.js';

function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join(', ');
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Read-only view of an indexed note, with its links and backlinks (spec §6.3). */
export function NotePage() {
  const { resourceId = '' } = useParams();
  const [params] = useSearchParams();
  const path = params.get('path') ?? '';
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const doc = useDocument(resourceId, path);
  const d = doc.data;
  const frontmatter = d ? Object.entries(d.frontmatter) : [];

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <Link to="/knowledge" className="text-xs text-faint hover:text-fg">
        {t('note.back')}
      </Link>
      <FormError message={errorText(doc.error)} />
      {doc.isPending && <p className="text-sm text-faint">{t('app.loading')}</p>}
      {d && (
        <>
          <div>
            <h1 className="text-2xl font-semibold">{d.title}</h1>
            <p className="mt-1 text-xs text-faint">
              <Link to={`/projects/${d.projectId}`} className="hover:text-fg">
                {d.resourceLabel}
              </Link>{' '}
              · <span className="font-mono">{d.path}</span> ·{' '}
              {t('note.modified', { when: relativeTime(d.modifiedAt, new Date(), language) })} ·{' '}
              {t('note.indexed', { when: relativeTime(d.indexedAt, new Date(), language) })}
            </p>
            {d.tags.length > 0 && (
              <ul aria-label={t('note.tags')} className="mt-2 flex flex-wrap gap-1.5">
                {d.tags.map((tag) => (
                  <li
                    key={tag}
                    className="rounded-full border border-line px-2 py-0.5 text-xs text-muted"
                  >
                    #{tag}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              {frontmatter.length > 0 && (
                <dl
                  aria-label={t('note.properties')}
                  className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl border border-line p-4 text-sm"
                >
                  {frontmatter.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted">{k}</dt>
                      <dd className="min-w-0 break-words">{show(v)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <pre
                data-testid="note-content"
                className="overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-bg p-4 font-mono text-sm leading-relaxed"
              >
                {d.content}
              </pre>
            </div>

            <aside className="flex flex-col gap-6 text-sm">
              <section>
                <h2 className="mb-2 font-medium">{t('note.links')}</h2>
                {d.links.length === 0 && <p className="text-faint">{t('note.none')}</p>}
                <ul aria-label={t('note.links')} className="flex flex-col gap-1">
                  {d.links.map((l) => (
                    <li key={l.target}>
                      {l.path ? (
                        <Link
                          to={notePath(resourceId, l.path)}
                          className="text-accent hover:underline"
                        >
                          {l.target}
                        </Link>
                      ) : (
                        <span className="text-faint" title={t('note.unresolved')}>
                          {l.target}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
              <section>
                <h2 className="mb-2 font-medium">{t('note.backlinks')}</h2>
                {d.backlinks.length === 0 && <p className="text-faint">{t('note.none')}</p>}
                <ul aria-label={t('note.backlinks')} className="flex flex-col gap-1">
                  {d.backlinks.map((b) => (
                    <li key={b.path}>
                      <Link
                        to={notePath(resourceId, b.path)}
                        className="text-accent hover:underline"
                      >
                        {b.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
