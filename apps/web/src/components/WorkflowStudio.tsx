import type { Workflow } from '@acc/contracts';
import { Download, GitCompare, History, Save, Sparkles } from 'lucide-react';
import { useId, useState } from 'react';
import {
  useDraftWorkflow,
  useSaveWorkflow,
  useWorkflowVersions,
  workflowExportUrl,
} from '../api/workflows.js';
import { Inspection } from './Inspection.js';
import { formatUsd, relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { lineDiff } from '../lineDiff.js';
import { Button, Card, FormError } from './ui.js';

const STYLE = {
  same: 'text-muted',
  added: 'bg-ok/10 text-ok',
  removed: 'bg-danger/10 text-danger',
} as const;
const SIGN = { same: ' ', added: '+', removed: '-' } as const;

function Compare({ before, after }: { before: string; after: string }) {
  const t = useT();
  const lines = lineDiff(before, after);
  if (!lines) return <p className="mt-3 text-xs text-faint">{t('studio.tooLargeToCompare')}</p>;
  if (lines.every((l) => l.kind === 'same')) {
    return <p className="mt-3 text-xs text-faint">{t('studio.sameAsApproved')}</p>;
  }
  return (
    <pre
      data-testid="workflow-diff"
      className="mt-3 max-h-[28rem] overflow-auto rounded-lg border border-line bg-bg py-2 font-mono text-xs"
    >
      {lines.map((l, i) => (
        <div key={i} className={`px-3 ${STYLE[l.kind]}`}>
          {SIGN[l.kind]} {l.text}
        </div>
      ))}
    </pre>
  );
}

/**
 * The Workflow Studio (Phase 4 · M18): edit the code, compare it with the approved version,
 * and draft changes with AI. Saving writes the file on the computer; it does not approve it.
 */
export function WorkflowStudio({
  workflow,
  content,
  approvedContent,
  devCostUsd,
}: {
  workflow: Workflow;
  content: string;
  approvedContent: string | null;
  devCostUsd: number;
}) {
  const t = useT();
  const errorText = useErrorText();
  const id = useId();
  const save = useSaveWorkflow(workflow.repositoryId);
  const draft = useDraftWorkflow(workflow.repositoryId);
  const [text, setText] = useState(content);
  const { language } = usePreferences();
  const versions = useWorkflowVersions(workflow.repositoryId, workflow.file);
  /** The code the editor is compared with: an approved version, or null for no comparison. */
  const [base, setBase] = useState<string | null>(null);
  const [instructions, setInstructions] = useState('');
  const changed = text !== content;

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">{t('workflows.code')}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {changed && <span className="text-xs text-warn">{t('studio.unsaved')}</span>}
            {approvedContent !== null && (
              <Button
                variant="ghost"
                onClick={() => setBase((b) => (b === null ? approvedContent : null))}
              >
                <GitCompare className="size-4" aria-hidden />{' '}
                {base !== null ? t('studio.hideCompare') : t('studio.compare')}
              </Button>
            )}
            <a
              href={workflowExportUrl(workflow.repositoryId, workflow.file)}
              download
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted hover:bg-raised hover:text-fg"
            >
              <Download className="size-4" aria-hidden /> {t('library.export')}
            </a>
            <Button
              disabled={!changed || save.isPending}
              onClick={() =>
                save.mutate({ file: workflow.file, content: text, baseHash: workflow.hash })
              }
            >
              <Save className="size-4" aria-hidden /> {t('studio.save')}
            </Button>
          </div>
        </div>
        <label htmlFor={`${id}-code`} className="sr-only">
          {t('workflows.code')}
        </label>
        <textarea
          id={`${id}-code`}
          data-testid="workflow-editor"
          spellCheck={false}
          rows={Math.min(30, Math.max(10, text.split('\n').length + 1))}
          className="mt-3 w-full rounded-lg border border-line bg-bg p-3 font-mono text-xs text-fg focus:border-accent focus:outline-none"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <p className="mt-2 text-xs text-faint">{t('studio.saveHint')}</p>
        <FormError message={errorText(save.error)} />
        {base !== null && <Compare before={base} after={text} />}
        <Inspection content={text} language={workflow.language} />
      </Card>
      <Card>
        <h2 className="flex items-center gap-2 font-medium">
          <History className="size-4 text-accent" aria-hidden /> {t('library.versions')}
        </h2>
        {versions.data && versions.data.length === 0 && (
          <p className="mt-2 text-sm text-faint">{t('library.noVersions')}</p>
        )}
        <ul className="mt-2 flex flex-col gap-1.5" aria-label={t('library.versions')}>
          {versions.data?.map((v) => (
            <li
              key={v.hash}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-xs"
              data-testid="workflow-version"
            >
              <span>
                <code className="font-mono">{v.hash.slice(0, 8)}</code> ·{' '}
                {relativeTime(v.approvedAt, new Date(), language)}
                {v.hash === workflow.hash && ` · ${t('library.current')}`}
              </span>
              {v.content !== null && (
                <span className="flex gap-1">
                  <Button variant="ghost" onClick={() => setBase(v.content)}>
                    {t('library.compareWith')}
                  </Button>
                  <Button variant="ghost" onClick={() => v.content !== null && setText(v.content)}>
                    {t('library.restore')}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <h2 className="flex items-center gap-2 font-medium">
          <Sparkles className="size-4 text-accent" aria-hidden /> {t('studio.aiTitle')}
        </h2>
        <p className="mt-1 text-xs text-muted">{t('studio.aiHint')}</p>
        <label htmlFor={`${id}-ask`} className="mt-3 block text-sm text-muted">
          {t('studio.instructions')}
        </label>
        <textarea
          id={`${id}-ask`}
          rows={3}
          className="mt-1.5 w-full rounded-lg border border-line bg-bg p-3 text-sm text-fg focus:border-accent focus:outline-none"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button
            variant="ghost"
            disabled={!instructions.trim() || draft.isPending}
            onClick={() =>
              draft.mutate(
                { file: workflow.file, instructions, current: text },
                { onSuccess: (d) => setText(d.code) },
              )
            }
          >
            <Sparkles className="size-4" aria-hidden />{' '}
            {draft.isPending ? t('studio.writing') : t('studio.write')}
          </Button>
          <span className="text-xs text-faint" data-testid="workflow-costs">
            {t('studio.costs', { dev: formatUsd(devCostUsd) })}
          </span>
        </div>
        {draft.data && (
          <p
            className="mt-3 rounded-lg border border-line p-3 text-sm"
            data-testid="workflow-draft"
          >
            {draft.data.summary}{' '}
            <span className="text-xs text-faint">
              ({draft.data.model} · {formatUsd(draft.data.costUsd)}) · {t('studio.draftNotSaved')}
            </span>
          </p>
        )}
        <FormError message={errorText(draft.error)} />
      </Card>
    </>
  );
}
