import { AGENT_TOOLS, type AgentTool } from '@acc/contracts';
import { ArrowLeft, Pause, Play, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAgents, useDeleteAgent, useSaveAgent, useSetAgentPaused } from '../api/agents.js';
import { useIntegrations } from '../api/integrations.js';
import { connectedProvider, useProviders } from '../api/providers.js';
import { TOOL_LABEL, useAgentText } from '../components/agents.js';
import { PerformanceCard } from '../components/quality.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { useErrorText, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

interface Draft {
  name: string;
  description: string;
  instructions: string;
  model: string | null;
  tools: AgentTool[];
  integrations: string[];
}

/** The form, filled from the agent being edited (or empty for a new one). */
function AgentForm({
  id,
  initial,
  builtin,
}: {
  id: string | null;
  initial: Draft;
  builtin: boolean;
}) {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const save = useSaveAgent();
  const remove = useDeleteAgent();
  const providers = useProviders();
  const models = connectedProvider(providers.data)?.models ?? [];
  const integrations = useIntegrations();
  const [draft, setDraft] = useState<Draft>(initial);
  const formId = useId();
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const toggle = (tool: AgentTool) =>
    set(
      'tools',
      draft.tools.includes(tool) ? draft.tools.filter((x) => x !== tool) : [...draft.tools, tool],
    );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Keep the catalogue's order so the list reads the same everywhere.
    const body = { ...draft, tools: AGENT_TOOLS.filter((x) => draft.tools.includes(x)) };
    save.mutate(id ? { id, body } : { id: null, body }, {
      onSuccess: () => void navigate('/activity'),
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <TextField
        label={t('agents.name')}
        value={draft.name}
        onChange={(e) => set('name', e.target.value)}
        maxLength={80}
        required
      />
      <TextField
        label={t('agents.description')}
        value={draft.description}
        onChange={(e) => set('description', e.target.value)}
        maxLength={300}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${formId}-instructions`} className="text-sm text-muted">
          {t('agents.instructions')}
        </label>
        <textarea
          id={`${formId}-instructions`}
          rows={8}
          className={fieldClass}
          value={draft.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          required
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${formId}-model`} className="text-sm text-muted">
          {t('agents.model')}
        </label>
        <select
          id={`${formId}-model`}
          className={fieldClass}
          value={draft.model ?? ''}
          onChange={(e) => set('model', e.target.value || null)}
        >
          <option value="">{t('agents.modelAuto')}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
          {draft.model && !models.some((m) => m.id === draft.model) && (
            <option value={draft.model}>{draft.model}</option>
          )}
        </select>
        <p className="text-xs text-faint">{t('agents.modelHint')}</p>
      </div>
      {(integrations.data?.length ?? 0) > 0 && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm text-muted">{t('agents.integrations')}</legend>
          {integrations.data?.map((i) => (
            <label key={i.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.integrations.includes(i.id)}
                onChange={() =>
                  set(
                    'integrations',
                    draft.integrations.includes(i.id)
                      ? draft.integrations.filter((x) => x !== i.id)
                      : [...draft.integrations, i.id],
                  )
                }
              />
              {i.name}
            </label>
          ))}
          <p className="text-xs text-faint">{t('agents.integrationsHint')}</p>
        </fieldset>
      )}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm text-muted">{t('agents.tools')}</legend>
        {AGENT_TOOLS.map((tool) => (
          <label key={tool} className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.tools.includes(tool)}
              onChange={() => toggle(tool)}
            />
            {t(TOOL_LABEL[tool])}
            <span className="font-mono text-xs text-faint">{tool}</span>
          </label>
        ))}
        <p className="text-xs text-faint">{t('agents.toolsHint')}</p>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={save.isPending}>
          {t('agents.save')}
        </Button>
        {id && !builtin && (
          <Button
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(t('agents.confirmDelete', { name: draft.name }))) {
                remove.mutate(id, { onSuccess: () => void navigate('/activity') });
              }
            }}
          >
            <Trash2 className="size-4" aria-hidden /> {t('agents.delete')}
          </Button>
        )}
      </div>
      <FormError message={errorText(save.error ?? remove.error)} />
    </form>
  );
}

/** Create an agent (/activity/agents/new) or edit one, built-in specialists included. */
export function AgentPage() {
  const { id = 'new' } = useParams();
  const t = useT();
  const text = useAgentText();
  const agents = useAgents();
  const agent = agents.data?.find((a) => a.id === id);
  const isNew = id === 'new';
  const pause = useSetAgentPaused();

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10">
      <Link to="/activity" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.activity')}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">
          {isNew ? t('agents.new') : agent ? text.name(agent) : ''}
        </h1>
        {agent && (
          <Button
            variant="ghost"
            disabled={pause.isPending}
            onClick={() => pause.mutate({ id: agent.id, paused: !agent.pausedAt })}
          >
            {agent.pausedAt ? (
              <Play className="size-4" aria-hidden />
            ) : (
              <Pause className="size-4" aria-hidden />
            )}
            {t(agent.pausedAt ? 'agents.resume' : 'agents.pause')}
          </Button>
        )}
      </div>
      {agent?.pausedAt && (
        <p className="text-sm text-warn" role="status" data-testid="agent-paused">
          {t('agents.pausedHint')}
        </p>
      )}
      {agent?.builtin && <p className="text-sm text-muted">{t('agents.builtinHint')}</p>}
      <Card>
        {isNew ? (
          <AgentForm
            id={null}
            builtin={false}
            initial={{
              name: '',
              description: '',
              instructions: '',
              model: null,
              tools: ['list_project_folders', 'search_notes', 'read_note'],
              integrations: [],
            }}
          />
        ) : agent ? (
          <AgentForm
            key={agent.id}
            id={agent.id}
            builtin={agent.builtin !== null}
            initial={{
              name: agent.name,
              description: agent.description,
              instructions: agent.instructions,
              model: agent.model,
              tools: agent.tools,
              integrations: agent.integrations,
            }}
          />
        ) : agents.isSuccess ? (
          <p className="text-sm text-faint">{t('agents.notFound')}</p>
        ) : null}
      </Card>
      {agent && <PerformanceCard agent={agent} />}
    </div>
  );
}
