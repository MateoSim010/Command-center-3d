import { inspectWorkflow, type WorkflowLanguage } from '@acc/contracts';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { type MessageKey, useT } from '../i18n/index.js';

const STYLE = {
  danger: 'border-danger/40 text-danger',
  warning: 'border-warn/50 text-warn',
  info: 'border-line text-muted',
} as const;

/** The security inspection of workflow code (M19): what to check before approving it. */
export function Inspection({ content, language }: { content: string; language: WorkflowLanguage }) {
  const t = useT();
  const findings = inspectWorkflow(content, language);
  return (
    <div className="mt-3" data-testid="workflow-inspection">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {findings.length ? (
          <ShieldAlert className="size-3.5 text-warn" aria-hidden />
        ) : (
          <ShieldCheck className="size-3.5 text-ok" aria-hidden />
        )}
        {t('inspection.title')}
      </p>
      {findings.length === 0 ? (
        <p className="mt-1 text-xs text-faint">{t('inspection.none')}</p>
      ) : (
        <ul className="mt-1.5 flex flex-col gap-1">
          {findings.map((f) => (
            <li
              key={f.code}
              className={`rounded-lg border px-2.5 py-1.5 text-xs ${STYLE[f.severity]}`}
            >
              {t(`inspection.code.${f.code}` as MessageKey)}{' '}
              <span className="text-faint">
                · {t('inspection.line', { line: f.line })} ·{' '}
                <code className="font-mono">{f.excerpt}</code>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
