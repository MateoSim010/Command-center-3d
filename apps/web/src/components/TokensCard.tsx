import { API_TOKEN_SCOPES, type ApiTokenScope } from '@acc/contracts';
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useApiTokens, useCreateApiToken, useDeleteApiToken } from '../api/tokens.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError, TextField } from './ui.js';

const SCOPE_LABEL: Record<ApiTokenScope, MessageKey> = {
  read: 'tokens.scope.read',
  write: 'tokens.scope.write',
};
const LIFETIMES = ['30', '90', '365', 'never'] as const;
const LIFETIME_LABEL: Record<(typeof LIFETIMES)[number], MessageKey> = {
  '30': 'tokens.lifetime.30',
  '90': 'tokens.lifetime.90',
  '365': 'tokens.lifetime.365',
  never: 'tokens.lifetime.never',
};

/** Settings card: personal access tokens for scripts and the SDK (M40). */
export function TokensCard() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const list = useApiTokens();
  const create = useCreateApiToken();
  const remove = useDeleteApiToken();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiTokenScope>('read');
  const [lifetime, setLifetime] = useState<(typeof LIFETIMES)[number]>('90');
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const scopeId = useId();
  const lifetimeId = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const res = await create.mutateAsync({
      name,
      scope,
      expiresInDays: lifetime === 'never' ? null : (Number(lifetime) as 30 | 90 | 365),
    });
    setSecret(res.secret);
    setCopied(false);
    setName('');
  };
  const selectClass =
    'rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none';

  return (
    <Card>
      <section aria-label={t('tokens.title')}>
        <h2 className="font-medium">{t('tokens.title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('tokens.hint')}</p>

        {secret && (
          <div className="mt-4 rounded-xl border border-accent/40 bg-accent/5 p-3" role="status">
            <p className="text-sm font-medium">{t('tokens.once')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code
                data-testid="token-secret"
                className="min-w-0 flex-1 break-all rounded bg-bg px-2 py-1 font-mono text-xs"
              >
                {secret}
              </code>
              <Button
                variant="ghost"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(secret)
                    .then(() => setCopied(true))
                    .catch(() => {})
                }
              >
                {copied ? (
                  <Check className="size-4" aria-hidden />
                ) : (
                  <Copy className="size-4" aria-hidden />
                )}
                {t(copied ? 'tokens.copied' : 'tokens.copy')}
              </Button>
              <Button variant="ghost" onClick={() => setSecret(null)}>
                {t('tokens.done')}
              </Button>
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => void submit(e).catch(() => {})}
          className="mt-4 flex flex-wrap items-end gap-3"
        >
          <div className="min-w-0 flex-1 basis-48">
            <TextField
              label={t('tokens.name')}
              required
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={scopeId} className="text-sm text-muted">
              {t('tokens.scope')}
            </label>
            <select
              id={scopeId}
              value={scope}
              onChange={(e) => setScope(e.target.value as ApiTokenScope)}
              className={selectClass}
            >
              {API_TOKEN_SCOPES.map((s) => (
                <option key={s} value={s}>
                  {t(SCOPE_LABEL[s])}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={lifetimeId} className="text-sm text-muted">
              {t('tokens.lifetime')}
            </label>
            <select
              id={lifetimeId}
              value={lifetime}
              onChange={(e) => setLifetime(e.target.value as (typeof LIFETIMES)[number])}
              className={selectClass}
            >
              {LIFETIMES.map((l) => (
                <option key={l} value={l}>
                  {t(LIFETIME_LABEL[l])}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="ghost" disabled={create.isPending}>
            <KeyRound className="size-4" aria-hidden /> {t('tokens.create')}
          </Button>
        </form>
        <FormError message={errorText(create.error ?? remove.error)} />

        {list.data && list.data.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2" aria-label={t('tokens.list')}>
            {list.data.map((tok) => (
              <li
                key={tok.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    {tok.name} <span className="font-mono text-xs text-faint">{tok.hint}…</span>
                  </p>
                  <p className="text-xs text-faint">
                    {t(SCOPE_LABEL[tok.scope])} ·{' '}
                    {tok.expiresAt
                      ? t('tokens.expires', {
                          when: relativeTime(tok.expiresAt, new Date(), language, 'always'),
                        })
                      : t('tokens.noExpiry')}{' '}
                    ·{' '}
                    {tok.lastUsedAt
                      ? t('tokens.used', {
                          when: relativeTime(tok.lastUsedAt, new Date(), language),
                        })
                      : t('tokens.unused')}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  disabled={remove.isPending}
                  aria-label={t('tokens.remove', { name: tok.name })}
                  onClick={() => {
                    if (window.confirm(t('tokens.confirmRemove', { name: tok.name }))) {
                      remove.mutate(tok.id);
                    }
                  }}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}
