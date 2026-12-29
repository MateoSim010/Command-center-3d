import {
  type Workflow,
  type WorkflowRun,
  workflowLanguage,
  workflowPackageSchema,
} from '@acc/contracts';
import { ArrowLeft, FileCode2, Play, Plus, RotateCw, Square } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useApproval } from '../api/git.js';
import {
  useCancelWorkflowRun,
  useImportWorkflow,
  useSaveWorkflow,
  useRunWorkflowAgain,
  useStartWorkflowRun,
  useWorkflowRun,
  useWorkflowRuns,
  useWorkflows,
  useWorkflowSource,
} from '../api/workflows.js';
import { ApproveControls, RiskBadge, RiskReasons } from '../components/quality.js';
import { Inspection } from '../components/Inspection.js';
import { WorkflowStudio } from '../components/WorkflowStudio.js';
import { WorkflowTriggers } from '../components/WorkflowTriggers.js';
import { Button, Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none';

const STATUS: Record<WorkflowRun['status'], { label: MessageKey; style: string }> = {
  awaiting_approval: {
    label: 'workflows.status.awaiting_approval',
    style: 'border-warn/50 text-warn',
  },
  running: { label: 'workflows.status.running', style: 'border-accent/50 text-accent' },
  succeeded: { label: 'workflows.status.succeeded', style: 'border-ok/40 text-ok' },
  failed: { label: 'workflows.status.failed', style: 'border-danger/40 text-danger' },
  canceled: { label: 'workflows.status.canceled', style: 'border-line text-faint' },
  interrupted: { label: 'workflows.status.interrupted', style: 'border-line text-faint' },
};

function RunStatus({
  status,
  testId = 'workflow-run-status',
}: {
  status: WorkflowRun['status'];
  testId?: string;
}) {
  const t = useT();
  return (
    <span
      data-testid={testId}
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS[status].style}`}
    >
      {t(STATUS[status].label)}
    </span>
  );
}

const workflowPath = (w: Pick<Workflow, 'repositoryId' | 'file'>) =>
  `/workflows/${w.repositoryId}/${encodeURIComponent(w.file)}`;

function RunList({ runs }: { runs: WorkflowRun[] }) {
  const t = useT();
  const { language } = usePreferences();
  if (runs.length === 0) return <p className="mt-2 text-sm text-faint">{t('workflows.noRuns')}</p>;
  return (
    <ul className="mt-3 flex flex-col gap-2" aria-label={t('workflows.runs')}>
      {runs.map((r) => (
        <li key={r.id}>
          <Link
            to={`/workflows/runs/${r.id}`}
            className="flex items-start justify-between gap-3 rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
            data-testid="workflow-run-item"
          >
            <div className="min-w-0">
              <p className="font-mono text-sm">{r.file}</p>
              <p className="mt-0.5 text-xs text-faint">
                {r.repositoryLabel ?? '—'} · {t(`workflows.trigger.${r.trigger}`)} ·{' '}
                {relativeTime(r.createdAt, new Date(), language)}
                {r.durationMs !== null && ` · ${(r.durationMs / 1000).toFixed(1)} s`}
              </p>
            </div>
            <RunStatus status={r.status} testId="workflow-run-item-status" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

const TEMPLATES: Record<string, (name: string) => string> = {
  py: (name) =>
    [
      `# ${name}: describe in one sentence what this workflow does.`,
      'import json, os',
      '',
      'data = json.loads(os.environ.get("ACC_WORKFLOW_INPUT") or "null") or {}',
      'print("working…")',
      'print("::result::" + json.dumps({"ok": True}))',
      '',
    ].join('\n'),
  js: (name) =>
    [
      `// ${name}: describe in one sentence what this workflow does.`,
      "const input = JSON.parse(process.env.ACC_WORKFLOW_INPUT || 'null') ?? {};",
      "console.log('working…');",
      "console.log('::result::' + JSON.stringify({ ok: true }));",
      '',
    ].join('\n'),
};
const templateFor = (file: string) =>
  (file.endsWith('.py') ? TEMPLATES.py! : TEMPLATES.js!)(file.replace(/\.[^.]+$/, ''));

/** Creates a workflow file from a small template and opens it in the Studio. */
function NewWorkflow({
  repositories,
}: {
  repositories: { repositoryId: string; repositoryLabel: string }[];
}) {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const [repositoryId, setRepositoryId] = useState(repositories[0]?.repositoryId ?? '');
  const [file, setFile] = useState('');
  const save = useSaveWorkflow(repositoryId);
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(ts|mts|js|mjs|cjs|py)$/.test(file);
  if (repositories.length === 0) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { file, content: templateFor(file), baseHash: null },
      { onSuccess: () => void navigate(workflowPath({ repositoryId, file })) },
    );
  };
  return (
    <form
      onSubmit={submit}
      className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4"
    >
      <label className="flex flex-col gap-1.5 text-sm text-muted">
        {t('workflows.repository')}
        <select
          className={fieldClass}
          value={repositoryId}
          onChange={(e) => setRepositoryId(e.target.value)}
        >
          {repositories.map((r) => (
            <option key={r.repositoryId} value={r.repositoryId}>
              {r.repositoryLabel}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-sm text-muted">
        {t('studio.fileName')}
        <input
          className={`${fieldClass} w-56`}
          placeholder="daily-report.ts"
          value={file}
          onChange={(e) => setFile(e.target.value.trim())}
        />
      </label>
      <Button type="submit" variant="ghost" disabled={!valid || save.isPending}>
        <Plus className="size-4" aria-hidden /> {t('studio.new')}
      </Button>
      <FormError message={errorText(save.error)} />
    </form>
  );
}

/** Imports an exported workflow (M19): inspected, saved, not approved; schedules arrive off. */
function ImportWorkflow({
  repositories,
}: {
  repositories: { repositoryId: string; repositoryLabel: string }[];
}) {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const id = useId();
  const [repositoryId, setRepositoryId] = useState(repositories[0]?.repositoryId ?? '');
  const [pkg, setPkg] = useState<ReturnType<typeof workflowPackageSchema.parse> | null>(null);
  const [bad, setBad] = useState(false);
  const [file, setFile] = useState('');
  const importer = useImportWorkflow(repositoryId);
  if (repositories.length === 0) return null;
  const read = async (f: File | undefined) => {
    setPkg(null);
    setBad(false);
    if (!f) return;
    try {
      setPkg(workflowPackageSchema.parse(JSON.parse(await f.text())));
    } catch {
      setBad(true);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!pkg) return;
    importer.mutate(
      { package: pkg, ...(file && { file }) },
      {
        onSuccess: (res) =>
          void navigate(workflowPath({ repositoryId, file: res.file }), {
            state: { imported: res },
          }),
      },
    );
  };
  return (
    <Card>
      <h2 className="font-medium">{t('library.import')}</h2>
      <p className="mt-1 text-xs text-muted">{t('library.importHint')}</p>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('workflows.repository')}
            <select
              className={fieldClass}
              value={repositoryId}
              onChange={(e) => setRepositoryId(e.target.value)}
            >
              {repositories.map((r) => (
                <option key={r.repositoryId} value={r.repositoryId}>
                  {r.repositoryLabel}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor={`${id}-file`} className="flex flex-col gap-1.5 text-sm text-muted">
            {t('library.file')}
            <input
              id={`${id}-file`}
              type="file"
              accept=".json,application/json"
              className="text-sm"
              onChange={(e) => void read(e.target.files?.[0])}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('library.saveAs')}
            <input
              className={`${fieldClass} w-48`}
              placeholder={pkg?.file ?? ''}
              value={file}
              onChange={(e) => setFile(e.target.value.trim())}
            />
          </label>
        </div>
        {bad && <p className="text-xs text-danger">{t('library.badFile')}</p>}
        {pkg && (
          <div className="text-sm">
            <p className="font-mono">{pkg.file}</p>
            {pkg.description && <p className="text-xs text-muted">{pkg.description}</p>}
            <Inspection content={pkg.content} language={pkg.language} />
          </div>
        )}
        <div>
          <Button type="submit" variant="ghost" disabled={!pkg || importer.isPending}>
            {t('library.importButton')}
          </Button>
        </div>
        <FormError message={errorText(importer.error)} />
      </form>
    </Card>
  );
}

/** Workflows (spec §14.3, Phase 4): scripts in your repositories that run without AI. */
export function WorkflowsPage() {
  const t = useT();
  const errorText = useErrorText();
  const workflows = useWorkflows();
  const runs = useWorkflowRuns();
  const data = workflows.data;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.workflows')}</h1>
        <p className="mt-1 text-sm text-muted">{t('workflows.intro')}</p>
      </div>
      <Card>
        <h2 className="font-medium">{t('workflows.title')}</h2>
        <FormError message={errorText(workflows.error)} />
        {data && data.workflows.length === 0 && data.unavailable.length === 0 && (
          <p className="mt-2 text-sm text-faint">{t('workflows.none')}</p>
        )}
        <ul className="mt-3 flex flex-col gap-2" aria-label={t('workflows.title')}>
          {data?.workflows.map((w) => (
            <li key={`${w.repositoryId}/${w.file}`}>
              <Link
                to={workflowPath(w)}
                className="flex items-start gap-3 rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
                data-testid="workflow-item"
              >
                <FileCode2 className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-sm">{w.file}</p>
                  {w.description && <p className="text-xs text-muted">{w.description}</p>}
                  <p className="mt-1 text-xs text-faint">
                    {w.repositoryLabel} · {t(`workflows.lang.${w.language}` as MessageKey)} ·{' '}
                    {w.approved ? t('workflows.approved') : t('workflows.notApproved')}
                  </p>
                </div>
                {w.lastRun && (
                  <RunStatus status={w.lastRun.status} testId="workflow-run-item-status" />
                )}
              </Link>
            </li>
          ))}
        </ul>
        {data && data.unavailable.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1 text-xs text-faint">
            {data.unavailable.map((u) => (
              <li key={u.repositoryId}>
                {u.repositoryLabel}: {t(`workflows.unavailable.${u.reason}` as MessageKey)}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-xs text-faint">{t('workflows.howTo')}</p>
        {data && <NewWorkflow repositories={data.repositories} />}
      </Card>
      {data && <ImportWorkflow repositories={data.repositories} />}
      <Card>
        <h2 className="font-medium">{t('workflows.recentRuns')}</h2>
        <RunList runs={runs.data ?? []} />
      </Card>
    </div>
  );
}

/** One workflow: its code exactly as on the computer, a way to run it, and its runs. */
export function WorkflowPage() {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const id = useId();
  const { repositoryId = '', file = '' } = useParams();
  const source = useWorkflowSource(repositoryId, file);
  const runs = useWorkflowRuns({ repositoryId, file });
  const start = useStartWorkflowRun(repositoryId);
  const [input, setInput] = useState('{}');
  const [timeoutSec, setTimeoutSec] = useState(300);
  let parsed: unknown;
  let inputError = false;
  try {
    parsed = input.trim() ? JSON.parse(input) : null;
  } catch {
    inputError = true;
  }
  const workflow = source.data?.workflow;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!workflow || inputError) return;
    start.mutate(
      { file: workflow.file, hash: workflow.hash, input: parsed, timeoutSec },
      { onSuccess: (run) => void navigate(`/workflows/runs/${run.id}`) },
    );
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/workflows" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.workflows')}
      </Link>
      <FormError message={errorText(source.error)} />
      {workflow && source.data && (
        <>
          <div>
            <h1 className="font-mono text-xl font-semibold">{workflow.file}</h1>
            {workflow.description && (
              <p className="mt-1 text-sm text-muted">{workflow.description}</p>
            )}
            <p className="mt-1 text-xs text-faint">
              {workflow.repositoryLabel} · {t(`workflows.lang.${workflow.language}` as MessageKey)}{' '}
              · {t('workflows.version', { hash: workflow.hash.slice(0, 8) })} ·{' '}
              {workflow.approved ? t('workflows.approved') : t('workflows.notApproved')}
            </p>
          </div>
          <Card>
            <h2 className="font-medium">{t('workflows.run')}</h2>
            <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
              <label htmlFor={`${id}-input`} className="text-sm text-muted">
                {t('workflows.input')}
              </label>
              <textarea
                id={`${id}-input`}
                rows={3}
                className={fieldClass}
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
              {inputError && <p className="text-xs text-danger">{t('workflows.badJson')}</p>}
              <label className="flex flex-col gap-1.5 text-sm text-muted">
                {t('workflows.timeout')}
                <input
                  type="number"
                  min={1}
                  max={3600}
                  className={`${fieldClass} w-32`}
                  value={timeoutSec}
                  onChange={(e) => setTimeoutSec(Number(e.target.value))}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={inputError || start.isPending}>
                  <Play className="size-4" aria-hidden /> {t('workflows.start')}
                </Button>
                {!workflow.approved && (
                  <span className="text-xs text-warn">{t('workflows.needsApproval')}</span>
                )}
              </div>
              <FormError message={errorText(start.error)} />
            </form>
          </Card>
          <WorkflowTriggers repositoryId={repositoryId} file={workflow.file} />
          <WorkflowStudio
            key={workflow.hash}
            workflow={workflow}
            content={source.data.content}
            approvedContent={source.data.approvedContent}
            devCostUsd={source.data.devCostUsd}
          />
          <Card>
            <h2 className="font-medium">{t('workflows.runs')}</h2>
            <RunList runs={runs.data ?? []} />
          </Card>
        </>
      )}
    </div>
  );
}

/** One run: approval if it waits for one, then output, result and how it ended. */
export function WorkflowRunPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const { id = '' } = useParams();
  const run = useWorkflowRun(id);
  const cancel = useCancelWorkflowRun();
  const again = useRunWorkflowAgain();
  const navigate = useNavigate();
  const r = run.data;
  const approval = useApproval(r?.status === 'awaiting_approval' ? r.approvalId : null);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link
        to={
          r?.repositoryId
            ? workflowPath({ repositoryId: r.repositoryId, file: r.file })
            : '/workflows'
        }
        className="flex items-center gap-2 text-sm text-muted hover:text-fg"
      >
        <ArrowLeft className="size-4" aria-hidden /> {r?.file ?? t('nav.workflows')}
      </Link>
      <FormError message={errorText(run.error)} />
      {r && (
        <>
          <div className="flex items-start justify-between gap-4">
            <h1 className="font-mono text-xl font-semibold">{r.file}</h1>
            <RunStatus status={r.status} />
          </div>
          {r.status === 'awaiting_approval' && approval.data?.status === 'pending' && (
            <Card>
              <div className="flex items-center gap-2">
                <h2 className="font-medium">{t('workflows.approveTitle')}</h2>
                <RiskBadge level={approval.data.risk.level} />
              </div>
              <p className="mt-1 text-sm text-muted">{t('workflows.approveHint')}</p>
              <RiskReasons reasons={approval.data.risk.reasons} />
              <pre className="mt-3 max-h-80 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-xs">
                {typeof approval.data.params.content === 'string'
                  ? approval.data.params.content
                  : ''}
              </pre>
              {typeof approval.data.params.content === 'string' && workflowLanguage(r.file) && (
                <Inspection
                  content={approval.data.params.content}
                  language={workflowLanguage(r.file)!}
                />
              )}
              <ApproveControls
                approval={approval.data}
                approveLabel={t('workflows.approveAndRun')}
                rejectLabel={t('approvals.reject')}
                icon={<Play className="size-4" aria-hidden />}
                onDone={() => void run.refetch()}
              />
            </Card>
          )}
          <Card className="text-sm">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-faint">{t('workflows.repository')}</dt>
                <dd>{r.repositoryLabel ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.started')}</dt>
                <dd>{relativeTime(r.createdAt, new Date(), language)}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('workflows.startedBy')}</dt>
                <dd data-testid="workflow-run-trigger">
                  {t(`workflows.trigger.${r.trigger}`)}
                  {r.maxAttempts > 1 &&
                    ` · ${t('workflows.attempt', { attempt: r.attempt, max: r.maxAttempts })}`}
                  {r.retryOf && (
                    <>
                      {' · '}
                      <Link
                        to={`/workflows/runs/${r.retryOf}`}
                        className="text-accent hover:underline"
                      >
                        {t('workflows.retryOf')}
                      </Link>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('workflows.duration')}</dt>
                <dd>{r.durationMs !== null ? `${(r.durationMs / 1000).toFixed(1)} s` : '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('workflows.exitCode')}</dt>
                <dd>{r.exitCode ?? '—'}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-faint">{t('workflows.input')}</dt>
                <dd className="font-mono text-xs">{JSON.stringify(r.input)}</dd>
              </div>
            </dl>
            {r.error && <p className="mt-3 text-danger">{r.error}</p>}
            {r.nextRetryAt && (
              <p className="mt-3 text-warn" data-testid="workflow-next-retry">
                {t('workflows.nextRetry', {
                  when: relativeTime(r.nextRetryAt, new Date(), language),
                })}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {(r.status === 'running' || r.status === 'awaiting_approval' || r.nextRetryAt) && (
                <Button
                  variant="ghost"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate(r.id)}
                >
                  <Square className="size-4" aria-hidden />{' '}
                  {r.nextRetryAt && r.status !== 'running'
                    ? t('workflows.stopRetrying')
                    : t('workflows.cancel')}
                </Button>
              )}
              {r.status !== 'running' && r.status !== 'awaiting_approval' && (
                <Button
                  variant="ghost"
                  disabled={again.isPending}
                  onClick={() =>
                    again.mutate(r.id, {
                      onSuccess: (next) => void navigate(`/workflows/runs/${next.id}`),
                    })
                  }
                >
                  <RotateCw className="size-4" aria-hidden /> {t('workflows.runAgain')}
                </Button>
              )}
            </div>
            <FormError message={errorText(cancel.error ?? again.error)} />
          </Card>
          {r.result !== null && (
            <Card>
              <h2 className="font-medium">{t('workflows.result')}</h2>
              <pre
                data-testid="workflow-result"
                className="mt-3 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-xs"
              >
                {JSON.stringify(r.result, null, 2)}
              </pre>
            </Card>
          )}
          {r.output !== null && (
            <Card>
              <h2 className="font-medium">{t('workflows.output')}</h2>
              {r.truncated && <p className="mt-1 text-xs text-faint">{t('approvals.truncated')}</p>}
              <pre
                data-testid="workflow-output"
                className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 font-mono text-xs"
              >
                {r.output || t('workflows.noOutput')}
              </pre>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
