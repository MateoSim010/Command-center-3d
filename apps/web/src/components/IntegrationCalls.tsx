import { Check, X } from 'lucide-react';
import { useDecideIntegrationCall, useIntegrationCalls } from '../api/integrations.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

/**
 * Calls an agent wants to make with an integration tool set to "ask" (M35): what it wants to
 * send, and Allow or Don't allow. Nothing reaches the other application before the owner's yes.
 */
export function IntegrationCalls({ runId, running }: { runId: string; running: boolean }) {
  const t = useT();
  const errorText = useErrorText();
  const calls = useIntegrationCalls(runId, running);
  const decide = useDecideIntegrationCall(runId);
  if (!running || !calls.data?.length) return null;
  return (
    <Card className="border-warn/50">
      <h2 className="font-medium">{t('integrations.calls.title')}</h2>
      <p className="mt-1 text-sm text-muted">{t('integrations.calls.hint')}</p>
      <ul className="mt-3 flex flex-col gap-3">
        {calls.data.map((c) => (
          <li
            key={c.id}
            className="rounded-xl border border-line p-3"
            data-testid="integration-call"
          >
            <p className="text-sm">
              {t('integrations.calls.wants', { integration: c.integration })}{' '}
              <span className="font-mono">{c.tool}</span>
            </p>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-bg p-2 font-mono text-xs text-muted">
              {JSON.stringify(c.input, null, 2)}
            </pre>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                disabled={decide.isPending}
                onClick={() => decide.mutate({ callId: c.id, allow: true })}
              >
                <Check className="size-4" aria-hidden /> {t('integrations.calls.allow')}
              </Button>
              <Button
                variant="ghost"
                disabled={decide.isPending}
                onClick={() => decide.mutate({ callId: c.id, allow: false })}
              >
                <X className="size-4" aria-hidden /> {t('integrations.calls.deny')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <FormError message={errorText(decide.error)} />
    </Card>
  );
}
