import type { ProjectDetail } from '@acc/contracts';
import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useConversations, useCreateConversation } from '../api/conversations.js';
import { useCreateWorkstream, useProject, useUpdateProject } from '../api/projects.js';
import { useProviders } from '../api/providers.js';
import { useUsage } from '../api/usage.js';
import { BudgetEditor } from '../components/BudgetEditor.js';
import { ConversationList } from '../components/ConversationList.js';
import { DecisionsCard } from '../components/Decisions.js';
import { ProjectOverview } from '../components/ProjectOverview.js';
import { ResourcesCard } from '../components/ResourcesCard.js';
import {
  ProjectResearchPanel,
  ProjectResultsPanel,
  ProjectRunsPanel,
  ProjectWorkspace,
} from '../components/ProjectWorkspace.js';
import { formatUsd } from '../format.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';

function EditProject({ project, onDone }: { project: ProjectDetail; onDone: () => void }) {
  const t = useT();
  const errorText = useErrorText();
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await update.mutateAsync({ name, description });
    onDone();
  };
  return (
    <Card>
      <form onSubmit={(e) => void submit(e).catch(() => {})} className="flex flex-col gap-4">
        <TextField
          label={t('projects.name')}
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label={t('projects.description')}
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <FormError message={errorText(update.error)} />
        <div className="flex gap-2">
          <Button type="submit" disabled={update.isPending}>
            {t('common.save')}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Workstreams({
  project,
  selected,
  onSelect,
}: {
  project: ProjectDetail;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const t = useT();
  const errorText = useErrorText();
  const create = useCreateWorkstream(project.id);
  const [name, setName] = useState('');
  const chip = (active: boolean) =>
    `rounded-full border px-3 py-1 text-xs ${active ? 'border-accent text-fg' : 'border-line text-muted hover:text-fg'}`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(name);
    setName('');
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('project.workstreams')}
      >
        <button
          type="button"
          className={chip(selected === null)}
          onClick={() => onSelect(null)}
          aria-pressed={selected === null}
        >
          {t('chats.all')}
        </button>
        {project.workstreams.map((w) => (
          <button
            key={w.id}
            type="button"
            className={chip(selected === w.id)}
            aria-pressed={selected === w.id}
            onClick={() => onSelect(w.id)}
          >
            {w.name}
          </button>
        ))}
        {!project.archivedAt && (
          <form
            onSubmit={(e) => void submit(e).catch(() => {})}
            className="flex items-center gap-1"
          >
            <label htmlFor="new-workstream" className="sr-only">
              {t('project.newWorkstream')}
            </label>
            <input
              id="new-workstream"
              placeholder={t('project.addWorkstream')}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-32 rounded-full border border-dashed border-line bg-transparent px-3 py-1 text-xs placeholder:text-faint focus:border-accent focus:outline-none"
            />
            {name.trim() && (
              <button
                type="submit"
                className="rounded-full p-1 text-muted hover:text-fg"
                aria-label={t('project.addWorkstream')}
              >
                <Plus className="size-3.5" aria-hidden />
              </button>
            )}
          </form>
        )}
      </div>
      <FormError message={errorText(create.error)} />
    </div>
  );
}

/** Project-level model default and budget (spec §7.3, §29). */
function ProjectAiSettings({ project }: { project: ProjectDetail }) {
  const t = useT();
  const errorText = useErrorText();
  const update = useUpdateProject(project.id);
  const providers = useProviders();
  const usage = useUsage();
  const models = providers.data?.flatMap((p) => p.models) ?? [];
  const spend = usage.data?.byProject.find((r) => r.projectId === project.id);
  const budget = usage.data?.budgets.find((b) => b.projectId === project.id);

  return (
    <Card>
      <h2 className="mb-3 font-medium">{t('project.aiBudget')}</h2>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <label htmlFor="default-model" className="text-sm">
              {t('project.defaultModel')}
            </label>
            <p className="text-xs text-faint">{t('project.defaultModelHint')}</p>
          </div>
          <select
            id="default-model"
            value={project.defaultModel ?? ''}
            disabled={update.isPending || project.archivedAt !== null}
            onChange={(e) => update.mutate({ defaultModel: e.target.value || null })}
            className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-muted focus:border-accent focus:outline-none"
          >
            <option value="">{t('project.automatic')}</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
        </div>
        <FormError message={errorText(update.error)} />
        <div className="border-t border-line pt-4">
          <p className="mb-2 text-sm">
            {t('project.spent')}{' '}
            <span data-testid="project-spend">{formatUsd(spend?.costUsd ?? 0)}</span>
          </p>
          {usage.data && <BudgetEditor projectId={project.id} budget={budget} />}
        </div>
      </div>
    </Card>
  );
}

export function ProjectPage() {
  const { id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const project = useProject(id);
  const conversations = useConversations({ projectId: id });
  const update = useUpdateProject(id);
  const createConversation = useCreateConversation();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [workstream, setWorkstream] = useState<string | null>(null);

  if (project.isPending) return <p className="p-10 text-sm text-faint">{t('app.loading')}</p>;
  if (project.isError) {
    return (
      <div className="p-10 text-sm">
        <p className="text-muted">{errorText(project.error)}</p>
        <Link to="/projects" className="text-accent">
          {t('project.backToProjects')}
        </Link>
      </div>
    );
  }

  const p = project.data;
  const archived = p.archivedAt !== null;
  const visible = conversations.data?.filter(
    (c) => workstream === null || c.workstreamId === workstream,
  );
  const wsName = (wid: string | null) => p.workstreams.find((w) => w.id === wid)?.name ?? null;

  const newConversation = async () => {
    const c = await createConversation.mutateAsync({ projectId: p.id, workstreamId: workstream });
    void navigate(`/chats/${c.id}`);
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <Link to="/projects" className="text-xs text-faint hover:text-fg">
        {t('project.back')}
      </Link>

      {editing ? (
        <EditProject project={p} onDone={() => setEditing(false)} />
      ) : (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-semibold">
              {p.name}
              {archived && (
                <span className="rounded-full border border-line px-2 py-0.5 text-xs font-normal text-faint">
                  {t('project.archived')}
                </span>
              )}
            </h1>
            {p.description && <p className="mt-1 text-sm text-muted">{p.description}</p>}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              variant="ghost"
              className="px-2.5"
              onClick={() => setEditing(true)}
              aria-label={t('project.edit')}
            >
              <Pencil className="size-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              onClick={() => update.mutate({ archived: !archived })}
              disabled={update.isPending}
            >
              {archived ? (
                <ArchiveRestore className="size-4" aria-hidden />
              ) : (
                <Archive className="size-4" aria-hidden />
              )}
              {archived ? t('conv.restore') : t('conv.archive')}
            </Button>
          </div>
        </div>
      )}
      <FormError message={errorText(update.error)} />

      <ProjectWorkspace
        key={p.id}
        projectId={p.id}
        panels={{
          overview: <ProjectOverview projectId={p.id} />,
          chats: (
            <Card className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">{t('project.conversations')}</h2>
                {!archived && (
                  <Button
                    onClick={() => void newConversation().catch(() => {})}
                    disabled={createConversation.isPending}
                  >
                    <Plus className="size-4" aria-hidden /> {t('project.newConversation')}
                  </Button>
                )}
              </div>
              <Workstreams project={p} selected={workstream} onSelect={setWorkstream} />
              <FormError message={errorText(createConversation.error)} />
              <ConversationList
                error={errorText(conversations.error)}
                conversations={visible}
                empty={t('project.empty')}
                describe={(c) => wsName(c.workstreamId)}
              />
            </Card>
          ),
          runs: <ProjectRunsPanel projectId={p.id} />,
          research: <ProjectResearchPanel projectId={p.id} />,
          results: <ProjectResultsPanel projectId={p.id} />,
          resources: <ResourcesCard projectId={p.id} archived={archived} />,
          decisions: <DecisionsCard projectId={p.id} archived={archived} />,
          settings: <ProjectAiSettings project={p} />,
        }}
      />
    </div>
  );
}
