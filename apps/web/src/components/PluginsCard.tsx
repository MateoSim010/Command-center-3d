import { PLUGIN_NAME_PATTERN, type PluginFinding, type PluginPreview } from '@acc/contracts';
import { AlertTriangle, Download, Info, Package, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useAgents } from '../api/agents.js';
import { useIntegrations } from '../api/integrations.js';
import {
  useInspectPlugin,
  useInstallPlugin,
  useMakePlugin,
  usePlugins,
  useRemovePlugin,
} from '../api/plugins.js';
import { useWorkflows } from '../api/workflows.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { Button, Card, FormError, TextField } from './ui.js';

const selectClass =
  'rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none';

function findingText(t: ReturnType<typeof useT>, f: PluginFinding) {
  const detail = f.code === 'workflow' ? t(`inspection.code.${f.detail}` as MessageKey) : f.detail;
  return t(`plugins.finding.${f.code}` as MessageKey, { item: f.item, detail });
}

/** Install from a file: first a preview of what it adds and what to watch, then the owner's yes. */
function InstallPlugin() {
  const t = useT();
  const errorText = useErrorText();
  const fileId = useId();
  const repoId = useId();
  const inspect = useInspectPlugin();
  const install = useInstallPlugin();
  const workflows = useWorkflows();
  const repositories = workflows.data?.repositories ?? [];
  const [plugin, setPlugin] = useState<unknown>(null);
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [hash, setHash] = useState('');
  const [bad, setBad] = useState(false);
  const [repositoryId, setRepositoryId] = useState('');
  const [done, setDone] = useState<string | null>(null);

  const read = async (f: File | undefined) => {
    setPreview(null);
    setBad(false);
    setDone(null);
    install.reset();
    if (!f) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await f.text());
    } catch {
      setBad(true);
      return;
    }
    setPlugin(parsed);
    setHash(typeof parsed === 'object' && parsed && 'hash' in parsed ? String(parsed.hash) : '');
    setPreview(await inspect.mutateAsync(parsed));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!preview) return;
    const repo = repositoryId || repositories[0]?.repositoryId;
    install.mutate(
      {
        plugin,
        approvedHash: hash,
        ...(preview.workflows.length > 0 && repo && { repositoryId: repo }),
      },
      {
        onSuccess: (p) => {
          setPreview(null);
          setDone(t('plugins.installed', { name: p.name }));
        },
      },
    );
  };

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3" aria-label={t('plugins.install')}>
      <h3 className="text-sm font-medium">{t('plugins.install')}</h3>
      <label htmlFor={fileId} className="flex flex-col gap-1.5 text-sm text-muted">
        {t('plugins.file')}
        <input
          id={fileId}
          type="file"
          accept=".json,application/json"
          className="max-w-full text-sm"
          onChange={(e) => void read(e.target.files?.[0]).catch(() => {})}
        />
      </label>
      {bad && <p className="text-xs text-danger">{t('plugins.badFile')}</p>}
      <FormError message={errorText(inspect.error)} />
      {done && (
        <p className="text-sm text-accent" role="status">
          {done}
        </p>
      )}
      {preview && (
        <div
          className="flex flex-col gap-3 rounded-xl border border-line p-3"
          data-testid="plugin-preview"
        >
          <div>
            <p className="font-medium">
              {preview.name} <span className="text-xs text-faint">{preview.version}</span>
            </p>
            {preview.description && <p className="text-xs text-muted">{preview.description}</p>}
            {preview.installed && (
              <p className="mt-1 text-xs text-danger">
                {t('plugins.alreadyInstalled', { version: preview.installed })}
              </p>
            )}
          </div>
          <div className="text-sm">
            <p className="text-xs font-medium text-muted">{t('plugins.adds')}</p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {preview.agents.map((a) => (
                <li key={a.name}>{t('plugins.addsAgent', { name: a.installAs })}</li>
              ))}
              {preview.integrations.map((i) => (
                <li key={i.name} className="break-all">
                  {t('plugins.addsIntegration', { name: i.installAs, url: i.url })}
                </li>
              ))}
              {preview.workflows.map((w) => (
                <li key={w.file} className="font-mono text-xs">
                  {t('plugins.addsWorkflow', { file: w.file })}
                </li>
              ))}
            </ul>
          </div>
          {preview.findings.length > 0 && (
            <ul className="flex flex-col gap-1 text-xs" aria-label={t('plugins.watch')}>
              {preview.findings.map((f, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  {f.severity === 'info' ? (
                    <Info className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden />
                  )}
                  <span className="min-w-0 break-words">{findingText(t, f)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted">{t('plugins.safeStart')}</p>
          {preview.workflows.length > 0 &&
            (repositories.length > 0 ? (
              <label htmlFor={repoId} className="flex flex-col gap-1.5 text-sm text-muted">
                {t('plugins.repository')}
                <select
                  id={repoId}
                  className={selectClass}
                  value={repositoryId || repositories[0]?.repositoryId}
                  onChange={(e) => setRepositoryId(e.target.value)}
                >
                  {repositories.map((r) => (
                    <option key={r.repositoryId} value={r.repositoryId}>
                      {r.repositoryLabel}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="text-xs text-danger">{t('plugins.noRepository')}</p>
            ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={
                install.isPending ||
                !!preview.installed ||
                (preview.workflows.length > 0 && repositories.length === 0)
              }
            >
              <Package className="size-4" aria-hidden /> {t('plugins.installButton')}
            </Button>
            <Button variant="ghost" onClick={() => setPreview(null)}>
              {t('plugins.cancel')}
            </Button>
          </div>
          <FormError message={errorText(install.error)} />
        </div>
      )}
    </form>
  );
}

/** Make a plugin of your own agents, integrations and workflows, to share. */
function MakePlugin() {
  const t = useT();
  const errorText = useErrorText();
  const agents = useAgents();
  const integrations = useIntegrations();
  const workflows = useWorkflows();
  const make = useMakePlugin();
  const [name, setName] = useState('');
  const [version, setVersion] = useState('1.0.0');
  const [description, setDescription] = useState('');
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [integrationIds, setIntegrationIds] = useState<string[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const own = (agents.data ?? []).filter((a) => a.builtin === null);
  const shareable = (integrations.data ?? []).filter((i) => i.kind === 'mcp_http');
  const flows = workflows.data?.workflows ?? [];
  const toggle = (list: string[], set: (v: string[]) => void, id: string) =>
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    make.mutate(
      {
        name,
        version,
        description,
        agentIds,
        integrationIds,
        workflows: files.map((k) => {
          const [repositoryId, ...rest] = k.split('/');
          return { repositoryId: repositoryId!, file: rest.join('/') };
        }),
      },
      {
        onSuccess: (plugin) => {
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(plugin, null, 2)], { type: 'application/json' }),
          );
          const a = document.createElement('a');
          a.href = url;
          a.download = `${plugin.name}-${plugin.version}.acc-plugin.json`;
          a.click();
          URL.revokeObjectURL(url);
        },
      },
    );
  };
  const box = 'flex items-center gap-2 text-sm';
  const nothing = own.length === 0 && shareable.length === 0 && flows.length === 0;

  return (
    <form onSubmit={submit} className="mt-6 flex flex-col gap-3" aria-label={t('plugins.make')}>
      <h3 className="text-sm font-medium">{t('plugins.make')}</h3>
      <p className="text-xs text-muted">{t('plugins.makeHint')}</p>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <TextField
            label={t('plugins.name')}
            required
            pattern={PLUGIN_NAME_PATTERN.source}
            title={t('plugins.nameRule')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="w-28">
          <TextField
            label={t('plugins.version')}
            required
            pattern="\d+\.\d+\.\d+"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
          />
        </div>
      </div>
      <TextField
        label={t('plugins.description')}
        maxLength={500}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      {nothing && <p className="text-xs text-faint">{t('plugins.nothingToShare')}</p>}
      {own.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs font-medium text-muted">{t('plugins.agents')}</legend>
          {own.map((a) => (
            <label key={a.id} className={box}>
              <input
                type="checkbox"
                checked={agentIds.includes(a.id)}
                onChange={() => toggle(agentIds, setAgentIds, a.id)}
              />
              <span className="min-w-0 break-words">{a.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      {shareable.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs font-medium text-muted">{t('plugins.integrations')}</legend>
          {shareable.map((i) => (
            <label key={i.id} className={box}>
              <input
                type="checkbox"
                checked={integrationIds.includes(i.id)}
                onChange={() => toggle(integrationIds, setIntegrationIds, i.id)}
              />
              <span className="min-w-0 break-words">{i.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      {flows.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs font-medium text-muted">{t('plugins.workflows')}</legend>
          {flows.map((w) => {
            const key = `${w.repositoryId}/${w.file}`;
            return (
              <label key={key} className={box}>
                <input
                  type="checkbox"
                  checked={files.includes(key)}
                  onChange={() => toggle(files, setFiles, key)}
                />
                <span className="min-w-0 break-all font-mono text-xs">
                  {w.file} <span className="font-sans text-faint">· {w.repositoryLabel}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      <p className="text-xs text-muted">{t('plugins.neverShared')}</p>
      <div>
        <Button type="submit" variant="ghost" disabled={make.isPending}>
          <Download className="size-4" aria-hidden /> {t('plugins.download')}
        </Button>
      </div>
      <FormError message={errorText(make.error)} />
    </form>
  );
}

/** Settings card: plugins bundle agents, integration addresses and workflows (M41). */
export function PluginsCard() {
  const t = useT();
  const errorText = useErrorText();
  const list = usePlugins();
  const remove = useRemovePlugin();
  const [kept, setKept] = useState<string | null>(null);

  return (
    <Card>
      <section aria-label={t('plugins.title')}>
        <h2 className="font-medium">{t('plugins.title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('plugins.hint')}</p>

        {list.data && list.data.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2" aria-label={t('plugins.list')}>
            {list.data.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    {p.name} <span className="text-xs text-faint">{p.version}</span>
                  </p>
                  <p className="break-words text-xs text-faint">
                    {[...p.agents, ...p.integrations].map((x) => x.name).join(', ') ||
                      t('plugins.empty')}
                    {p.workflows.length > 0 &&
                      ` · ${t('plugins.workflowCount', { count: p.workflows.length })}`}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  disabled={remove.isPending}
                  aria-label={t('plugins.remove', { name: p.name })}
                  onClick={() => {
                    if (window.confirm(t('plugins.confirmRemove', { name: p.name }))) {
                      remove.mutate(p.id, {
                        onSuccess: (res) =>
                          setKept(
                            res.keptWorkflows.length
                              ? t('plugins.keptWorkflows', {
                                  files: res.keptWorkflows.map((w) => w.file).join(', '),
                                })
                              : null,
                          ),
                      });
                    }
                  }}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {kept && (
          <p className="mt-2 text-xs text-muted" role="status">
            {kept}
          </p>
        )}
        <FormError message={errorText(remove.error)} />

        <InstallPlugin />
        <MakePlugin />
      </section>
    </Card>
  );
}
