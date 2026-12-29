import { FolderKanban, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCreateProject, useProjects } from '../api/projects.js';
import { FilterField } from '../components/FilterField.js';
import { matchesFilter } from '../filter.js';
import { relativeTime } from '../format.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';

function NewProjectForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const errorText = useErrorText();
  const create = useCreateProject();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const project = await create.mutateAsync({ name, description });
    onDone();
    void navigate(`/projects/${project.id}`);
  };

  return (
    <Card>
      <form onSubmit={(e) => void submit(e).catch(() => {})} className="flex flex-col gap-4">
        <h2 className="font-medium">{t('projects.new')}</h2>
        <TextField
          label={t('projects.name')}
          required
          maxLength={120}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label={t('projects.descriptionOptional')}
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <FormError message={errorText(create.error)} />
        <div className="flex gap-2">
          <Button type="submit" disabled={create.isPending}>
            {t('projects.create')}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function ProjectsPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const projects = useProjects(showArchived);
  const shown = projects.data?.filter((p) => matchesFilter(query, p.name, p.description)) ?? [];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t('projects.title')}</h1>
        {!creating && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden /> {t('projects.new')}
          </Button>
        )}
      </div>

      {creating && <NewProjectForm onDone={() => setCreating(false)} />}

      <FilterField label={t('projects.search')} value={query} onChange={setQuery} />

      <label className="flex items-center gap-2 text-sm text-muted">
        <input
          type="checkbox"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
          className="accent-accent"
        />
        {t('projects.showArchived')}
      </label>

      {projects.isPending ? (
        <p className="text-sm text-faint">{t('app.loading')}</p>
      ) : projects.isError ? (
        <FormError message={errorText(projects.error)} />
      ) : projects.data.length === 0 ? (
        <p className="text-sm text-faint">
          {showArchived ? t('projects.emptyArchived') : t('projects.empty')}
        </p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-faint">{t('projects.noMatch')}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label={t('projects.title')}>
          {shown.map((p) => (
            <li key={p.id} className="min-w-0">
              <Link
                to={`/projects/${p.id}`}
                className="flex h-full flex-col gap-2 rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-accent/50"
              >
                <div className="flex items-center gap-2">
                  <FolderKanban className="size-4 text-accent" aria-hidden />
                  <span className="truncate font-medium">{p.name}</span>
                </div>
                {p.description && (
                  <p className="line-clamp-2 text-sm text-muted">{p.description}</p>
                )}
                <p className="mt-auto text-xs text-faint">
                  {t('projects.meta', {
                    count:
                      p.conversationCount === 1
                        ? t('projects.conversationsOne')
                        : t('projects.conversationsMany', { count: p.conversationCount }),
                    when: relativeTime(p.updatedAt, new Date(), language),
                  })}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
