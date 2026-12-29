import { EMBEDDING_MODELS } from '@acc/contracts';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useSemanticActions, useSemanticSearch } from '../api/knowledge.js';
import { useModelActions, useModelPulls, useProviders } from '../api/providers.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

/**
 * Meaning-based search (M11): choose a local embedding model, download it after confirming,
 * and follow how many note sections have been read. Everything runs in the user's Ollama.
 */
export function SemanticSearchCard() {
  const t = useT();
  const errorText = useErrorText();
  const { data: status } = useSemanticSearch();
  const { setModel, retry } = useSemanticActions();
  const { data: providers } = useProviders();
  const ollama = providers?.find((p) => p.id === 'ollama');
  const connected = ollama?.connection?.status === 'active';
  const pulls = useModelPulls('ollama', connected);
  const { pull } = useModelActions('ollama');
  const [choice, setChoice] = useState<string>(EMBEDDING_MODELS[0].name);
  if (!status) return null;

  const model = status.model;
  const info = EMBEDDING_MODELS.find((m) => m.name === model);
  const downloading = pulls.data?.find((p) => p.name === model && p.status === 'downloading');
  const download = () => {
    if (!model) return;
    const question = t('semantic.confirmDownload', {
      name: model,
      size: String(info?.sizeMb ?? '?'),
    });
    if (window.confirm(question)) pull.mutate(model);
  };

  const line =
    status.state === 'indexing'
      ? t('semantic.state.indexing', {
          done: status.embedded.toLocaleString(),
          total: status.sections.toLocaleString(),
        })
      : status.state === 'ready'
        ? t('semantic.state.ready', { total: status.sections.toLocaleString() })
        : status.state === 'not_installed'
          ? t('semantic.state.not_installed', { name: model ?? '' })
          : status.state === 'error'
            ? t('semantic.state.error', { error: status.error ?? '' })
            : t(`semantic.state.${status.state}`);

  return (
    <Card>
      <h2 className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4 text-accent" aria-hidden />
        {t('semantic.title')}
      </h2>
      <p className="mt-1 text-sm text-muted">{t('semantic.hint')}</p>

      {model === null ? (
        <fieldset className="mt-3 flex flex-col gap-1" disabled={!connected}>
          <legend className="mb-1 text-sm text-muted">{t('semantic.model')}</legend>
          {EMBEDDING_MODELS.map((m) => (
            <label key={m.name} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name="embedding-model"
                value={m.name}
                checked={choice === m.name}
                onChange={() => setChoice(m.name)}
              />
              <span className="font-mono text-xs">{m.name}</span>
              <span className="text-xs text-faint">
                · {t(m.multilingual ? 'semantic.multilingual' : 'semantic.englishOnly')} · ≈{' '}
                {m.sizeMb} MB
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="mt-3 text-sm">
          {t('semantic.model')}: <span className="font-mono text-xs">{model}</span>
        </p>
      )}

      <p className="mt-3 text-sm" data-testid="semantic-status" role="status">
        {line}
      </p>
      {status.state === 'indexing' && status.sections > 0 && (
        <progress
          className="mt-2 h-1.5 w-full accent-[var(--acc-accent)]"
          max={status.sections}
          value={status.embedded}
        />
      )}
      {downloading && (
        <progress
          className="mt-2 h-1.5 w-full accent-[var(--acc-accent)]"
          max={downloading.totalBytes || 1}
          value={downloading.completedBytes}
          aria-label={t('semantic.download', { name: downloading.name })}
        />
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {model === null ? (
          <Button
            onClick={() => setModel.mutate(choice)}
            disabled={!connected || setModel.isPending}
          >
            {t('semantic.turnOn')}
          </Button>
        ) : (
          <>
            {status.state === 'not_installed' && !downloading && (
              <Button onClick={download} disabled={pull.isPending}>
                {t('semantic.download', { name: model })}
              </Button>
            )}
            {status.state === 'error' && (
              <Button onClick={() => retry.mutate()} disabled={retry.isPending}>
                {t('semantic.retry')}
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => setModel.mutate(null)}
              disabled={setModel.isPending}
            >
              {t('semantic.turnOff')}
            </Button>
          </>
        )}
      </div>
      <FormError message={errorText(setModel.error ?? retry.error ?? pull.error)} />
    </Card>
  );
}
