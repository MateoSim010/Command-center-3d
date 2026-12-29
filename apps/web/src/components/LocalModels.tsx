import type { Provider } from '@acc/contracts';
import { Download, Trash2, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useModelActions, useModelPulls } from '../api/providers.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Button, FormError, TextField } from './ui.js';

/**
 * Suggested models from the Ollama library, with their approximate download size, so the
 * owner knows what they agree to. Sizes are for the default (4-bit) versions.
 */
export const SUGGESTED_MODELS: {
  name: string;
  sizeGb: number;
  what: 'small' | 'general' | 'strong';
}[] = [
  { name: 'llama3.2:3b', sizeGb: 2.0, what: 'small' },
  { name: 'gemma3:4b', sizeGb: 3.3, what: 'small' },
  { name: 'qwen2.5:7b', sizeGb: 4.7, what: 'general' },
  { name: 'llama3.1:8b', sizeGb: 4.9, what: 'general' },
  { name: 'qwen2.5:14b', sizeGb: 9.0, what: 'strong' },
];

const gb = (bytes: number) => (bytes / 1e9).toFixed(1);

/** Installed local models, and downloads — each one only after the owner confirms it. */
export function LocalModels({ provider }: { provider: Provider }) {
  const t = useT();
  const errorText = useErrorText();
  const pulls = useModelPulls(provider.id, true);
  const { pull, cancel, remove } = useModelActions(provider.id);
  const [custom, setCustom] = useState('');
  const installed = new Set(provider.models.map((m) => m.id.replace(/^ollama\//, '')));
  const downloading = new Map(
    (pulls.data ?? []).filter((p) => p.status === 'downloading').map((p) => [p.name, p]),
  );

  const download = (name: string, sizeGb?: number) => {
    const question = sizeGb
      ? t('models.confirmSize', { name, size: sizeGb.toFixed(1) })
      : t('models.confirmUnknown', { name });
    if (window.confirm(question)) pull.mutate(name);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = custom.trim();
    if (name) download(name);
  };

  return (
    <div
      className="mt-4 flex flex-col gap-4 rounded-xl border border-line p-4"
      data-testid="local-models"
    >
      <div>
        <h3 className="text-sm font-medium">{t('models.installed')}</h3>
        {provider.models.length === 0 ? (
          <p className="mt-1 text-xs text-faint">{t('models.none')}</p>
        ) : (
          <ul className="mt-1 flex flex-col">
            {provider.models.map((m) => {
              const name = m.id.replace(/^ollama\//, '');
              return (
                <li key={m.id} className="flex items-center justify-between gap-3 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs">{name}</p>
                    <p className="truncate text-xs text-faint">{m.description}</p>
                  </div>
                  <Button
                    variant="ghost"
                    className="shrink-0 px-2 py-1 text-xs"
                    aria-label={t('models.remove', { name })}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(t('models.confirmRemove', { name }))) remove.mutate(name);
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {(pulls.data ?? []).filter((p) => p.status !== 'done').length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={t('models.downloads')}>
          {pulls.data
            ?.filter((p) => p.status !== 'done')
            .map((p) => (
              <li key={p.name} className="text-xs" data-testid="model-pull">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono">{p.name}</span>
                  <span className="text-faint">
                    {p.status === 'downloading'
                      ? p.totalBytes > 0
                        ? `${gb(p.completedBytes)} / ${gb(p.totalBytes)} GB`
                        : p.detail
                      : p.status === 'failed'
                        ? t('models.failed')
                        : t('models.canceled')}
                  </span>
                  {p.status === 'downloading' && (
                    <button
                      type="button"
                      className="text-faint hover:text-fg"
                      aria-label={t('models.cancel', { name: p.name })}
                      onClick={() => cancel.mutate(p.name)}
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  )}
                </div>
                {p.status === 'downloading' && (
                  <progress
                    className="mt-1 h-1.5 w-full accent-[var(--acc-accent)]"
                    max={p.totalBytes || 1}
                    value={p.completedBytes}
                  />
                )}
                {p.error && <p className="mt-1 text-danger">{p.error}</p>}
              </li>
            ))}
        </ul>
      )}

      <div>
        <h3 className="text-sm font-medium">{t('models.download')}</h3>
        <p className="mt-1 text-xs text-faint">{t('models.downloadHint')}</p>
        <ul className="mt-2 flex flex-col">
          {SUGGESTED_MODELS.filter((m) => !installed.has(m.name)).map((m) => (
            <li key={m.name} className="flex items-center justify-between gap-3 py-1">
              <span className="text-xs">
                <span className="font-mono">{m.name}</span>{' '}
                <span className="text-faint">
                  · {t(`models.what.${m.what}`)} · ≈ {m.sizeGb.toFixed(1)} GB
                </span>
              </span>
              <Button
                variant="ghost"
                className="shrink-0 px-2 py-1 text-xs"
                disabled={downloading.has(m.name) || pull.isPending}
                onClick={() => download(m.name, m.sizeGb)}
              >
                <Download className="size-3.5" aria-hidden /> {t('models.get')}
              </Button>
            </li>
          ))}
        </ul>
        <form onSubmit={submit} className="mt-2 flex items-end gap-2">
          <TextField
            label={t('models.other')}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="mistral:7b"
          />
          <Button type="submit" variant="ghost" disabled={!custom.trim() || pull.isPending}>
            {t('models.get')}
          </Button>
        </form>
      </div>
      <FormError message={errorText(pull.error ?? remove.error ?? cancel.error)} />
    </div>
  );
}
