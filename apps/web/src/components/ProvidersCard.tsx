import type { Provider } from '@acc/contracts';
import { CheckCircle2, Cpu, KeyRound, TriangleAlert } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  useConnectProvider,
  useDisconnectProvider,
  useProviders,
  useTestProvider,
} from '../api/providers.js';
import { useErrorText, useT } from '../i18n/index.js';
import { LocalModels } from './LocalModels.js';
import { Button, Card, FormError, TextField } from './ui.js';

/** Providers connected by address: the usual address, and where to get the program. */
const SERVERS: Record<
  string,
  {
    url: string;
    label: 'providers.serverUrl' | 'providers.omnirouteUrl';
    note: 'providers.ollamaNote' | 'providers.omnirouteNote';
    site: { url: string; label: string };
  }
> = {
  ollama: {
    url: 'http://127.0.0.1:11434',
    label: 'providers.serverUrl',
    note: 'providers.ollamaNote',
    site: { url: 'https://ollama.com/download', label: 'ollama.com' },
  },
  omniroute: {
    url: 'http://127.0.0.1:20128',
    label: 'providers.omnirouteUrl',
    note: 'providers.omnirouteNote',
    site: { url: 'https://github.com/cheaper-inference/OmniRoute', label: 'GitHub' },
  },
};

/** Providers connected by the program to start: Claude Code, for a Claude subscription. */
const PROGRAMS: Record<
  string,
  {
    command: string;
    label: 'providers.claudeCodeCommand';
    intro: 'providers.claudeCodeIntro';
    note: 'providers.claudeCodeNote';
    site: { url: string; label: string };
  }
> = {
  'claude-code': {
    command: 'claude',
    label: 'providers.claudeCodeCommand',
    intro: 'providers.claudeCodeIntro',
    note: 'providers.claudeCodeNote',
    site: { url: 'https://claude.com/claude-code', label: 'claude.com' },
  },
};

const KEY_HELP: Record<string, { url: string; label: string }> = {
  anthropic: { url: 'https://platform.claude.com/settings/keys', label: 'Claude Console' },
};

function ProviderRow({ provider }: { provider: Provider }) {
  const t = useT();
  const errorText = useErrorText();
  const connect = useConnectProvider(provider.id);
  const test = useTestProvider(provider.id);
  const disconnect = useDisconnectProvider(provider.id);
  const [editing, setEditing] = useState(false);
  const isUrl = provider.credential === 'url';
  const isCommand = provider.credential === 'command';
  const server = isUrl ? (SERVERS[provider.id] ?? SERVERS.ollama!) : null;
  const program = isCommand ? (PROGRAMS[provider.id] ?? PROGRAMS['claude-code']!) : null;
  /** Shown as written: an address or a program, never a secret. */
  const plain = isUrl || isCommand;
  const [apiKey, setApiKey] = useState(server?.url ?? program?.command ?? '');
  const conn = provider.connection;
  const help = KEY_HELP[provider.id];
  const showForm = editing || !conn;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await connect.mutateAsync(
        isUrl
          ? { baseUrl: apiKey.trim() }
          : isCommand
            ? { command: apiKey.trim() }
            : { apiKey: apiKey.trim() },
      );
      if (!plain) setApiKey('');
      setEditing(false);
    } catch {
      // Shown below.
    }
  };

  return (
    <div
      className="border-t border-line py-4 first:border-t-0"
      data-testid={`provider-${provider.id}`}
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            {provider.local && <Cpu className="size-4 text-muted" aria-hidden />}
            {provider.displayName}
          </p>
          {conn ? (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
              {conn.status === 'active' ? (
                <CheckCircle2 className="size-3.5 text-accent" aria-hidden />
              ) : (
                <TriangleAlert className="size-3.5 text-danger" aria-hidden />
              )}
              <span data-testid="provider-status">
                {conn.status === 'active' ? t('providers.connected') : t('providers.rejected')} ·{' '}
                {plain ? conn.keyHint : t('providers.keyEnding', { hint: conn.keyHint })}
              </span>
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-faint">
              {provider.local
                ? t('providers.localIntro')
                : program
                  ? t(program.intro)
                  : provider.id === 'omniroute'
                    ? t('providers.omnirouteIntro')
                    : t('providers.notConnected')}
            </p>
          )}
          {conn && provider.unreachable && (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-danger" role="status">
              <TriangleAlert className="size-3.5" aria-hidden /> {provider.unreachable}
            </p>
          )}
        </div>
        {conn && !editing && (
          <div className="flex gap-2">
            <Button
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              onClick={() => test.mutate()}
              disabled={test.isPending}
            >
              {test.isPending ? t('providers.testing') : t('providers.test')}
            </Button>
            <Button
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              onClick={() => setEditing(true)}
            >
              {t('providers.replace')}
            </Button>
            <Button
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
            >
              {t('providers.remove')}
            </Button>
          </div>
        )}
      </div>
      <FormError message={errorText(test.error) ?? errorText(disconnect.error)} />
      {conn && !editing && provider.local && <LocalModels provider={provider} />}
      {conn && !editing && isUrl && !provider.local && !provider.unreachable && (
        <p className="mt-2 text-xs text-muted" data-testid="provider-models">
          {provider.models.length > 0
            ? t('providers.combos', { names: provider.models.map((m) => m.displayName).join(', ') })
            : t('providers.noCombos')}
        </p>
      )}

      {showForm && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 flex flex-col gap-3">
          <TextField
            label={server ? t(server.label) : program ? t(program.label) : t('providers.apiKey')}
            type={server ? 'url' : program ? 'text' : 'password'}
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={server ? server.url : program ? program.command : 'sk-ant-…'}
          />
          {server || program ? (
            <p className="text-xs text-faint">
              {t((server ?? program)!.note)}{' '}
              <a
                href={(server ?? program)!.site.url}
                target="_blank"
                rel="noreferrer"
                className="text-accent"
              >
                {(server ?? program)!.site.label}
              </a>
            </p>
          ) : (
            <p className="text-xs text-faint">
              {t('providers.keyNote', { provider: provider.displayName })}
              {help && (
                <>
                  {' '}
                  {t('providers.createIn', { link: '{link}' }).split('{link}')[0]}
                  <a href={help.url} target="_blank" rel="noreferrer" className="text-accent">
                    {help.label}
                  </a>
                  {t('providers.createIn', { link: '{link}' }).split('{link}')[1]}
                </>
              )}
            </p>
          )}
          <FormError message={errorText(connect.error)} />
          <div className="flex gap-2">
            <Button type="submit" disabled={connect.isPending || apiKey.trim().length === 0}>
              <KeyRound className="size-4" aria-hidden />
              {connect.isPending ? t('providers.checking') : t('providers.connect')}
            </Button>
            {editing && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

export function ProvidersCard() {
  const t = useT();
  const errorText = useErrorText();
  const providers = useProviders();
  return (
    <Card>
      <h2 className="mb-1 font-medium">{t('providers.title')}</h2>
      <p className="mb-2 text-sm text-muted">{t('providers.intro')}</p>
      {providers.isPending && <p className="text-sm text-faint">{t('app.loading')}</p>}
      <FormError message={errorText(providers.error)} />
      {providers.data?.map((p) => (
        <ProviderRow key={p.id} provider={p} />
      ))}
    </Card>
  );
}
