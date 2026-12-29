import type { WorkflowTrigger } from '@acc/contracts';
import { CalendarClock, Plus, Trash2, Webhook } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import {
  useCreateWorkflowTrigger,
  useDeleteWorkflowTrigger,
  useUpdateWorkflowTrigger,
  useWorkflowTriggers,
} from '../api/workflows.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none';

function TriggerItem({ trigger }: { trigger: WorkflowTrigger }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const update = useUpdateWorkflowTrigger();
  const remove = useDeleteWorkflowTrigger();
  const Icon = trigger.kind === 'schedule' ? CalendarClock : Webhook;
  return (
    <li className="rounded-xl border border-line p-3 text-sm" data-testid="workflow-trigger">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {trigger.kind === 'schedule' ? t('triggers.schedule') : t('triggers.webhook')}
            {trigger.cron && <span className="ml-2 font-mono text-xs">{trigger.cron}</span>}
          </p>
          {trigger.webhookPath && (
            <p className="mt-0.5 break-all font-mono text-xs text-muted">
              POST {window.location.origin}
              {trigger.webhookPath}
            </p>
          )}
          <p className="mt-0.5 text-xs text-faint">
            {trigger.enabled && trigger.nextRunAt
              ? t('triggers.next', {
                  when: relativeTime(trigger.nextRunAt, new Date(), language, 'always'),
                })
              : !trigger.enabled
                ? t('triggers.off')
                : null}
            {trigger.lastFiredAt &&
              ` · ${t('triggers.last', { when: relativeTime(trigger.lastFiredAt, new Date(), language) })}`}
            {trigger.maxAttempts > 1 &&
              ` · ${t('triggers.attempts', { count: trigger.maxAttempts })}`}
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input
            type="checkbox"
            checked={trigger.enabled}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ id: trigger.id, enabled: e.target.checked })}
          />
          {t('triggers.on')}
        </label>
        <button
          type="button"
          className="text-faint hover:text-danger"
          aria-label={t('triggers.delete')}
          disabled={remove.isPending}
          onClick={() => remove.mutate(trigger.id)}
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      <FormError message={errorText(update.error ?? remove.error)} />
    </li>
  );
}

/** Schedules and webhooks that start one workflow, and their retry policy (Phase 4 · M17). */
export function WorkflowTriggers({ repositoryId, file }: { repositoryId: string; file: string }) {
  const t = useT();
  const errorText = useErrorText();
  const id = useId();
  const triggers = useWorkflowTriggers(repositoryId, file);
  const create = useCreateWorkflowTrigger(repositoryId);
  const [kind, setKind] = useState<'schedule' | 'webhook'>('schedule');
  const [cron, setCron] = useState('0 9 * * 1-5');
  const [input, setInput] = useState('{}');
  const [attempts, setAttempts] = useState(1);
  const [token, setToken] = useState<{ token: string; path: string } | null>(null);
  let parsed: unknown;
  let inputError = false;
  try {
    parsed = input.trim() ? JSON.parse(input) : null;
  } catch {
    inputError = true;
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const policy = { file, maxAttempts: attempts };
    create.mutate(
      kind === 'schedule' ? { kind, cron, input: parsed, ...policy } : { kind, ...policy },
      {
        onSuccess: (res) => {
          setToken(
            res.token && res.trigger.webhookPath
              ? { token: res.token, path: res.trigger.webhookPath }
              : null,
          );
        },
      },
    );
  };

  return (
    <Card>
      <h2 className="font-medium">{t('triggers.title')}</h2>
      <p className="mt-1 text-xs text-muted">{t('triggers.hint')}</p>
      {triggers.data && triggers.data.length === 0 && (
        <p className="mt-2 text-sm text-faint">{t('triggers.none')}</p>
      )}
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('triggers.title')}>
        {triggers.data?.map((tr) => (
          <TriggerItem key={tr.id} trigger={tr} />
        ))}
      </ul>
      {token && (
        <div
          className="mt-3 rounded-lg border border-warn/50 bg-warn/5 p-3 text-xs"
          data-testid="webhook-token"
        >
          <p className="font-medium text-warn">{t('triggers.tokenOnce')}</p>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all font-mono">
            {`curl -X POST ${window.location.origin}${token.path} \\\n  -H "Authorization: Bearer ${token.token}" \\\n  -H "Content-Type: application/json" -d '{}'`}
          </pre>
        </div>
      )}
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('triggers.kind')}
            <select
              className={fieldClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as 'schedule' | 'webhook')}
            >
              <option value="schedule">{t('triggers.schedule')}</option>
              <option value="webhook">{t('triggers.webhook')}</option>
            </select>
          </label>
          {kind === 'schedule' && (
            <label className="flex flex-col gap-1.5 text-sm text-muted">
              {t('triggers.cron')}
              <input
                className={`${fieldClass} w-44`}
                value={cron}
                onChange={(e) => setCron(e.target.value)}
              />
            </label>
          )}
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('triggers.maxAttempts')}
            <input
              type="number"
              min={1}
              max={5}
              className={`${fieldClass} w-24`}
              value={attempts}
              onChange={(e) => setAttempts(Number(e.target.value))}
            />
          </label>
        </div>
        {kind === 'schedule' && (
          <>
            <p className="text-xs text-faint">{t('triggers.cronHint')}</p>
            <label htmlFor={`${id}-input`} className="text-sm text-muted">
              {t('triggers.input')}
            </label>
            <textarea
              id={`${id}-input`}
              rows={2}
              className={fieldClass}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            {inputError && <p className="text-xs text-danger">{t('workflows.badJson')}</p>}
          </>
        )}
        <div>
          <Button
            type="submit"
            variant="ghost"
            disabled={create.isPending || (kind === 'schedule' && inputError)}
          >
            <Plus className="size-4" aria-hidden /> {t('triggers.add')}
          </Button>
        </div>
        <FormError message={errorText(create.error)} />
      </form>
    </Card>
  );
}
