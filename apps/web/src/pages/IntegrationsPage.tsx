import {
  type CatalogEntry,
  INTEGRATION_CATALOG,
  INTEGRATION_PERMISSIONS,
  type Integration,
  type IntegrationPermission,
} from '@acc/contracts';
import { Plug, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useDevices } from '../api/devices.js';
import { Link } from 'react-router';
import {
  useCreateIntegration,
  useDeleteIntegration,
  useIntegrations,
  useRefreshIntegration,
  useUpdateIntegration,
} from '../api/integrations.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const PERMISSION_LABEL: Record<IntegrationPermission, MessageKey> = {
  off: 'integrations.permission.off',
  ask: 'integrations.permission.ask',
  allow: 'integrations.permission.allow',
};

const GROUP_LABEL: Record<string, MessageKey> = {
  development: 'integrations.group.development',
  cad: 'integrations.group.cad',
  creative: 'integrations.group.creative',
  productivity: 'integrations.group.productivity',
  knowledge: 'integrations.group.knowledge',
  research: 'integrations.group.research',
  any_app: 'integrations.group.any_app',
};

const HOW_LABEL: Record<NonNullable<CatalogEntry['how']>, MessageKey> = {
  git: 'integrations.how.git',
  checks: 'integrations.how.checks',
  obsidian: 'integrations.how.obsidian',
  web: 'integrations.how.web',
  desktop: 'integrations.how.desktop',
  folders: 'integrations.how.folders',
  claude_code: 'integrations.how.claude_code',
  search_service: 'integrations.how.search_service',
};

function ConnectCard() {
  const t = useT();
  const errorText = useErrorText();
  const create = useCreateIntegration();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [where, setWhere] = useState<'web' | 'computer'>('web');
  const devices = useDevices();
  const computers = (devices.data ?? []).filter((d) => d.kind === 'agent' && d.online);
  const [deviceId, setDeviceId] = useState('');
  const [server, setServer] = useState('');
  const computer = computers.find((d) => d.id === deviceId) ?? computers[0];
  const servers = computer?.mcp ?? [];
  const chosen = servers.find((m) => m.name === server) ?? servers[0];
  const whereId = useId();
  const deviceSelectId = useId();
  const serverSelectId = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (where === 'computer') {
      if (!computer || !chosen) return;
      await create.mutateAsync({ name, deviceId: computer.id, localServer: chosen.name });
    } else {
      await create.mutateAsync({ name, url, ...(token.trim() && { token }) });
    }
    setName('');
    setUrl('');
    setToken('');
  };
  const selectClass =
    'rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none';

  return (
    <Card>
      <h2 className="font-medium">{t('integrations.connect')}</h2>
      <p className="mt-1 text-sm text-muted">{t('integrations.connectHint')}</p>
      <form onSubmit={(e) => void submit(e).catch(() => {})} className="mt-4 flex flex-col gap-3">
        <TextField
          label={t('integrations.name')}
          required
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <fieldset className="flex flex-col gap-1.5">
          <legend id={whereId} className="mb-1.5 text-sm text-muted">
            {t('integrations.where')}
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {(['web', 'computer'] as const).map((w) => (
              <label key={w} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={whereId}
                  checked={where === w}
                  onChange={() => setWhere(w)}
                />
                {t(w === 'web' ? 'integrations.where.web' : 'integrations.where.computer')}
              </label>
            ))}
          </div>
        </fieldset>
        {where === 'web' ? (
          <>
            <TextField
              label={t('integrations.url')}
              hint={t('integrations.urlHint')}
              required
              type="url"
              inputMode="url"
              placeholder="https://"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <TextField
              label={t('integrations.token')}
              hint={t('integrations.tokenHint')}
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </>
        ) : computers.length === 0 ? (
          <p className="text-sm text-faint">{t('integrations.noComputer')}</p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={deviceSelectId} className="text-sm text-muted">
                {t('integrations.computer')}
              </label>
              <select
                id={deviceSelectId}
                value={computer?.id ?? ''}
                onChange={(e) => {
                  setDeviceId(e.target.value);
                  setServer('');
                }}
                className={selectClass}
              >
                {computers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            {servers.length === 0 ? (
              <p className="text-sm text-faint">
                {t('integrations.noLocalServer')}{' '}
                <code className="font-mono text-xs">
                  pnpm agent mcp add &lt;name&gt; -- &lt;command&gt;
                </code>
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={serverSelectId} className="text-sm text-muted">
                  {t('integrations.localServer')}
                </label>
                <select
                  id={serverSelectId}
                  value={chosen?.name ?? ''}
                  onChange={(e) => setServer(e.target.value)}
                  className={selectClass}
                >
                  {servers.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                </select>
                {chosen && (
                  <p className="break-all font-mono text-xs text-faint">
                    {[chosen.command, ...chosen.args].join(' ')}
                  </p>
                )}
              </div>
            )}
          </>
        )}
        <FormError message={errorText(create.error)} />
        <div>
          <Button type="submit" disabled={create.isPending || (where === 'computer' && !chosen)}>
            <Plug className="size-4" aria-hidden /> {t('integrations.connectButton')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function IntegrationCard({ integration: i }: { integration: Integration }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const update = useUpdateIntegration(i.id);
  const refresh = useRefreshIntegration(i.id);
  const remove = useDeleteIntegration(i.id);
  const [replacing, setReplacing] = useState(false);
  const [token, setToken] = useState('');
  const tokenId = useId();

  const setPermission = (tool: string, permission: IntegrationPermission) =>
    update.mutate({ permissions: { [tool]: permission } });

  return (
    <Card>
      <section aria-label={i.name}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-medium">{i.name}</h2>
            {i.url ? (
              <p className="break-all font-mono text-xs text-faint">{i.url}</p>
            ) : (
              <p className="text-xs text-faint">
                {t('integrations.onComputer', {
                  server: i.localServer ?? '',
                  computer: i.device?.name ?? '',
                })}
                {i.device && !i.device.online && ` · ${t('integrations.computerOffline')}`}
              </p>
            )}
          </div>
          <span
            className={`rounded-full border px-2 py-0.5 text-xs ${i.status === 'ok' ? 'border-ok/40 text-ok' : 'border-warn/40 text-warn'}`}
            data-testid="integration-status"
          >
            {t(i.status === 'ok' ? 'integrations.status.ok' : 'integrations.status.error')}
          </span>
        </div>
        {i.lastError && <p className="mt-2 text-sm text-warn">{i.lastError}</p>}
        {i.checkedAt && (
          <p className="mt-1 text-xs text-faint">
            {t('integrations.checked', { when: relativeTime(i.checkedAt, new Date(), language) })}
          </p>
        )}

        <h3 className="mt-4 text-sm font-medium">{t('integrations.tools')}</h3>
        <p className="text-xs text-faint">{t('integrations.toolsHint')}</p>
        {i.tools.length === 0 ? (
          <p className="mt-2 text-sm text-faint">{t('integrations.noTools')}</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2" aria-label={t('integrations.tools')}>
            {i.tools.map((tool) => (
              <li
                key={tool.name}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="break-all font-mono text-sm">{tool.name}</p>
                  {tool.description && <p className="text-xs text-muted">{tool.description}</p>}
                  {tool.readOnly !== null && (
                    <p className="text-xs text-faint">
                      {t(tool.readOnly ? 'integrations.readOnly' : 'integrations.changes')}
                    </p>
                  )}
                </div>
                <label className="sr-only" htmlFor={`${i.id}-${tool.name}`}>
                  {t('integrations.permissionFor', { tool: tool.name })}
                </label>
                <select
                  id={`${i.id}-${tool.name}`}
                  value={tool.permission}
                  disabled={update.isPending}
                  onChange={(e) =>
                    setPermission(tool.name, e.target.value as IntegrationPermission)
                  }
                  className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-muted focus:border-accent focus:outline-none"
                >
                  {INTEGRATION_PERMISSIONS.map((p) => (
                    <option key={p} value={p}>
                      {t(PERMISSION_LABEL[p])}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}

        <p className="mt-4 text-sm text-muted">
          {i.agents.length === 0 ? (
            t('integrations.noAgents')
          ) : (
            <>
              {t('integrations.usedBy')}{' '}
              {i.agents.map((a, n) => (
                <span key={a.id}>
                  {n > 0 && ', '}
                  <Link to={`/activity/agents/${a.id}`} className="text-accent hover:underline">
                    {a.name}
                  </Link>
                </span>
              ))}
            </>
          )}
        </p>

        {replacing && (
          <form
            className="mt-4 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              update.mutate({ token }, { onSuccess: () => setReplacing(false) });
            }}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <label htmlFor={tokenId} className="text-sm text-muted">
                {t('integrations.newToken')}
              </label>
              <input
                id={tokenId}
                type="password"
                required
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none"
              />
            </div>
            <Button type="submit" disabled={update.isPending}>
              {t('common.save')}
            </Button>
            <Button variant="ghost" onClick={() => setReplacing(false)}>
              {t('common.cancel')}
            </Button>
          </form>
        )}

        <FormError message={errorText(update.error ?? refresh.error ?? remove.error)} />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="ghost"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate(undefined)}
          >
            <RefreshCw className="size-4" aria-hidden /> {t('integrations.check')}
          </Button>
          {!replacing && i.kind === 'mcp_http' && (
            <Button variant="ghost" onClick={() => setReplacing(true)}>
              {t(i.hasToken ? 'integrations.replaceToken' : 'integrations.addToken')}
            </Button>
          )}
          {i.hasToken && (
            <Button variant="ghost" onClick={() => update.mutate({ token: null })}>
              {t('integrations.removeToken')}
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(t('integrations.confirmDelete', { name: i.name }))) {
                remove.mutate(undefined);
              }
            }}
          >
            <Trash2 className="size-4" aria-hidden /> {t('integrations.delete')}
          </Button>
        </div>
      </section>
    </Card>
  );
}

function Catalog() {
  const t = useT();
  const badge: Record<CatalogEntry['status'], { key: MessageKey; className: string }> = {
    built_in: { key: 'integrations.catalog.built_in', className: 'border-ok/40 text-ok' },
    partial: { key: 'integrations.catalog.partial', className: 'border-accent/40 text-accent' },
    not_yet: { key: 'integrations.catalog.not_yet', className: 'border-line text-faint' },
  };
  return (
    <Card>
      <h2 className="font-medium">{t('integrations.catalog.title')}</h2>
      <p className="mt-1 text-sm text-muted">{t('integrations.catalog.hint')}</p>
      <div className="mt-4 flex flex-col gap-5">
        {INTEGRATION_CATALOG.map((g) => (
          <section
            key={g.group}
            aria-label={t(GROUP_LABEL[g.group] ?? 'integrations.group.any_app')}
          >
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">
              {t(GROUP_LABEL[g.group] ?? 'integrations.group.any_app')}
            </h3>
            <ul className="flex flex-col gap-1.5">
              {g.apps.map((app) => (
                <li
                  key={app.name}
                  className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm"
                >
                  <span>{app.name}</span>
                  <span
                    className={`rounded-full border px-2 py-px text-[11px] ${badge[app.status].className}`}
                  >
                    {t(badge[app.status].key)}
                  </span>
                  {app.how && <span className="text-xs text-faint">{t(HOW_LABEL[app.how])}</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  );
}

/** Integrations (Phase 5 · M35, spec §16): MCP connections, per-tool permissions, the catalog. */
export function IntegrationsPage() {
  const t = useT();
  const list = useIntegrations();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{t('integrations.title')}</h1>
        <p className="mt-1 text-sm text-muted">{t('integrations.intro')}</p>
      </div>
      <ConnectCard />
      {list.data?.map((i) => (
        <IntegrationCard key={i.id} integration={i} />
      ))}
      <Catalog />
    </div>
  );
}
