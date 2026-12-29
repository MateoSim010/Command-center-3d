import type { GitFileChange, GitStatus } from '@acc/contracts';
import { ArrowDown, ArrowUp, GitBranch, Play, RefreshCw } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  useApprovals,
  useGitCommit,
  useGitDiff,
  useGitLog,
  useGitStatus,
  useRepositoryTasks,
  useRequestOperation,
} from '../api/git.js';
import { ApprovalItem } from '../components/Approvals.js';
import { LINE_STYLE } from '../components/diff.js';
import { TabList, TabPanel } from '../components/Tabs.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const KIND: Record<GitFileChange['kind'], MessageKey> = {
  added: 'git.added',
  modified: 'git.modified',
  deleted: 'git.deleted',
  renamed: 'git.renamed',
  untracked: 'git.untracked',
  conflicted: 'git.conflicted',
  other: 'git.changed',
};

/** A unified diff, coloured by line. */
function DiffView({
  repoId,
  file,
  commit,
}: {
  repoId: string;
  file: string;
  commit: string | null;
}) {
  const t = useT();
  const errorText = useErrorText();
  const diff = useGitDiff(repoId, file, commit);
  return (
    <div className="min-w-0">
      <p className="mb-2 truncate font-mono text-xs text-muted">{file}</p>
      <FormError message={errorText(diff.error)} />
      {diff.isPending && <p className="text-sm text-faint">{t('app.loading')}</p>}
      {diff.data?.binary && <p className="text-sm text-muted">{t('git.binary')}</p>}
      {diff.data && !diff.data.binary && (
        <pre
          data-testid="diff"
          className="max-h-[60vh] overflow-auto rounded-xl border border-line bg-bg py-2 font-mono text-xs leading-relaxed"
        >
          {diff.data.patch ? (
            diff.data.patch.split('\n').map((line, i) => (
              <div key={i} className={`px-3 ${LINE_STYLE(line)}`}>
                {line || ' '}
              </div>
            ))
          ) : (
            <div className="px-3 text-faint">{t('git.noDiff')}</div>
          )}
        </pre>
      )}
      {diff.data?.truncated && <p className="mt-1 text-xs text-faint">{t('git.truncated')}</p>}
    </div>
  );
}

function Changes({ repoId, status }: { repoId: string; status: GitStatus }) {
  const t = useT();
  const errorText = useErrorText();
  const request = useRequestOperation(repoId);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const files = status.files;
  const chosen = files.filter((f) => !excluded.has(f.path));
  const shown = files.find((f) => f.path === selected) ?? files[0];

  const toggle = (p: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // A rename commits both the new and the old path.
    const paths = chosen.flatMap((f) => [
      { path: f.path, blob: f.blob },
      ...(f.origPath ? [{ path: f.origPath, blob: null }] : []),
    ]);
    try {
      await request.mutateAsync({
        kind: 'commit',
        body: { message, files: paths, expectedHead: status.head },
      });
      setMessage('');
    } catch {
      // Shown below.
    }
  };

  if (files.length === 0) return <p className="text-sm text-faint">{t('git.clean')}</p>;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <ul aria-label={t('git.changedFiles')} className="flex flex-col">
          {files.map((f) => (
            <li
              key={f.path}
              className="flex items-center gap-2 border-t border-line py-1.5 first:border-t-0"
            >
              <input
                type="checkbox"
                aria-label={t('git.include', { file: f.path })}
                checked={!excluded.has(f.path)}
                disabled={!status.writable}
                onChange={() => toggle(f.path)}
                className="accent-[var(--acc-accent)]"
              />
              <button
                type="button"
                onClick={() => setSelected(f.path)}
                className={`min-w-0 flex-1 truncate text-left font-mono text-xs hover:text-fg ${shown?.path === f.path ? 'text-fg' : 'text-muted'}`}
              >
                {f.origPath ? `${f.origPath} → ${f.path}` : f.path}
              </button>
              <span className="shrink-0 text-[11px] text-faint">{t(KIND[f.kind])}</span>
            </li>
          ))}
        </ul>
        {status.truncated && <p className="text-xs text-faint">{t('git.moreFiles')}</p>}
        {status.writable && (
          <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
            <label className="flex flex-col gap-1.5 text-sm text-muted">
              {t('git.message')}
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                maxLength={5000}
                className="rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-fg focus:border-accent focus:outline-none"
              />
            </label>
            <FormError message={errorText(request.error)} />
            <Button
              type="submit"
              disabled={request.isPending || chosen.length === 0 || !message.trim()}
            >
              {t('git.requestCommit', { count: chosen.length })}
            </Button>
          </form>
        )}
      </div>
      {shown && <DiffView repoId={repoId} file={shown.path} commit={null} />}
    </div>
  );
}

function History({ repoId }: { repoId: string }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const [limit, setLimit] = useState(30);
  const [commit, setCommit] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const log = useGitLog(repoId, limit);
  const detail = useGitCommit(repoId, commit);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="min-w-0">
        <FormError message={errorText(log.error)} />
        {log.data?.commits.length === 0 && (
          <p className="text-sm text-faint">{t('git.noCommits')}</p>
        )}
        <ul aria-label={t('git.history')}>
          {log.data?.commits.map((c) => (
            <li key={c.id} className="border-t border-line first:border-t-0">
              <button
                type="button"
                onClick={() => {
                  setCommit(c.id);
                  setFile(null);
                }}
                className={`w-full py-2 text-left ${commit === c.id ? 'text-fg' : 'text-muted hover:text-fg'}`}
              >
                <span className="block truncate text-sm">{c.subject}</span>
                <span className="block text-xs text-faint">
                  <span className="font-mono">{c.shortId}</span> · {c.author} ·{' '}
                  {relativeTime(c.date, new Date(), language)}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {log.data?.more && (
          <Button
            variant="ghost"
            className="mt-2 px-3 py-1.5 text-xs"
            onClick={() => setLimit(limit + 30)}
          >
            {t('git.older')}
          </Button>
        )}
      </div>
      <div className="min-w-0">
        <FormError message={errorText(detail.error)} />
        {detail.data && (
          <div className="flex flex-col gap-3">
            <div>
              <p className="font-medium">{detail.data.subject}</p>
              {detail.data.body && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{detail.data.body}</p>
              )}
            </div>
            <ul aria-label={t('git.commitFiles')} className="font-mono text-xs">
              {detail.data.files.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    onClick={() => setFile(f.path)}
                    className={`py-0.5 hover:text-fg ${file === f.path ? 'text-fg' : 'text-muted'}`}
                  >
                    {f.status.slice(0, 1)} {f.origPath ? `${f.origPath} → ` : ''}
                    {f.path}
                  </button>
                </li>
              ))}
            </ul>
            {file && <DiffView repoId={repoId} file={file} commit={detail.data.id} />}
          </div>
        )}
      </div>
    </div>
  );
}

function Tasks({ repoId }: { repoId: string }) {
  const t = useT();
  const errorText = useErrorText();
  const tasks = useRepositoryTasks(repoId);
  const request = useRequestOperation(repoId);
  const runs = useApprovals({ resourceId: repoId, kind: 'task.run', limit: 10 });
  const finished = runs.data?.filter((r) => r.status !== 'pending') ?? [];

  return (
    <div className="flex flex-col gap-4">
      <FormError message={errorText(tasks.error ?? request.error)} />
      {tasks.data && !tasks.data.online && <p className="text-sm text-faint">{t('git.offline')}</p>}
      {tasks.data?.online && tasks.data.tasks.length === 0 && (
        <p className="text-sm text-faint">{t('git.noTasks')}</p>
      )}
      <ul className="flex flex-col">
        {tasks.data?.tasks.map((task) => (
          <li
            key={task.name}
            className="flex items-center justify-between gap-4 border-t border-line py-2 first:border-t-0"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium">{task.name}</p>
              <p className="truncate font-mono text-xs text-muted">
                {[task.command, ...task.args].join(' ')}
                {task.cwd && ` (${task.cwd})`}
              </p>
            </div>
            <Button
              variant="ghost"
              className="shrink-0 px-3 py-1.5 text-xs"
              disabled={request.isPending}
              onClick={() => request.mutate({ kind: 'task', name: task.name })}
            >
              <Play className="size-3.5" aria-hidden /> {t('git.run', { name: task.name })}
            </Button>
          </li>
        ))}
      </ul>
      {finished.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium">{t('git.recentRuns')}</h3>
          <ul className="flex flex-col gap-3">
            {finished.map((a) => (
              <ApprovalItem key={a.id} approval={a} showRepo={false} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function BranchSwitcher({ repoId, status }: { repoId: string; status: GitStatus }) {
  const t = useT();
  const errorText = useErrorText();
  const request = useRequestOperation(repoId);
  const [name, setName] = useState('');
  const others = status.branches.filter((b) => b !== status.branch);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        {others.length > 0 && (
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('git.switchTo')}
            <select
              value=""
              onChange={(e) =>
                e.target.value &&
                request.mutate({ kind: 'switch', body: { branch: e.target.value } })
              }
              className="rounded-lg border border-line bg-bg px-2 py-2 text-sm focus:border-accent focus:outline-none"
            >
              <option value="">{t('git.chooseBranch')}</option>
              {others.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            request.mutate(
              { kind: 'switch', body: { branch: name.trim(), create: true } },
              { onSuccess: () => setName('') },
            );
          }}
        >
          <TextField
            label={t('git.newBranch')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="feature/…"
          />
          <Button type="submit" variant="ghost" disabled={!name.trim() || request.isPending}>
            {t('git.create')}
          </Button>
        </form>
      </div>
      <FormError message={errorText(request.error)} />
    </div>
  );
}

type Tab = 'changes' | 'history' | 'tasks';
const TABS: { id: Tab; label: MessageKey }[] = [
  { id: 'changes', label: 'git.changes' },
  { id: 'history', label: 'git.history' },
  { id: 'tasks', label: 'git.tasks' },
];

/**
 * A linked repository (Phase 2 · M9): status, history and diffs read through the local agent.
 * Every change — commit, branch, pull, push, task — is requested here and runs only after it is
 * approved below.
 */
export function RepositoryPage() {
  const { projectId = '', id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const status = useGitStatus(id);
  const request = useRequestOperation(id);
  const approvals = useApprovals({ resourceId: id, limit: 20 });
  const tabsId = useId();
  const [tab, setTab] = useState<Tab>('changes');
  const s = status.data;

  // Requests and finished operations change what Git reports.
  const settled = useMemo(
    () =>
      approvals.data
        ?.filter((a) => a.completedAt)
        .map((a) => a.id)
        .join(),
    [approvals.data],
  );
  const { refetch } = status;
  useEffect(() => {
    if (settled !== undefined) void refetch();
  }, [settled, refetch]);

  const open =
    approvals.data?.filter((a) => a.status === 'pending' || a.status === 'running') ?? [];
  const recent =
    approvals.data?.filter((a) => a.kind !== 'task.run' && a.completedAt).slice(0, 5) ?? [];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10">
      <Link to={`/projects/${projectId}`} className="text-xs text-faint hover:text-fg">
        {t('git.back')}
      </Link>
      <FormError message={errorText(status.error)} />
      {status.isPending && <p className="text-sm text-faint">{t('app.loading')}</p>}
      {s && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold">{s.name}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                <GitBranch className="size-4" aria-hidden />
                <span data-testid="branch">{s.branch ?? t('git.detached')}</span>
                {s.upstream && (
                  <span className="text-faint">
                    → {s.upstream} · {t('git.aheadBehind', { ahead: s.ahead, behind: s.behind })}
                  </span>
                )}
                {s.head && (
                  <span className="font-mono text-xs text-faint">{s.head.slice(0, 7)}</span>
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="ghost"
                onClick={() => void status.refetch()}
                disabled={status.isFetching}
              >
                <RefreshCw
                  className={`size-4 ${status.isFetching ? 'animate-spin' : ''}`}
                  aria-hidden
                />
                {t('git.refresh')}
              </Button>
              {s.writable && s.upstream && (
                <Button
                  variant="ghost"
                  disabled={request.isPending}
                  onClick={() => request.mutate({ kind: 'pull' })}
                >
                  <ArrowDown className="size-4" aria-hidden /> {t('git.pull')}
                </Button>
              )}
              {s.writable && s.branch && s.head && (s.ahead > 0 || !s.upstream) && (
                <Button
                  variant="ghost"
                  disabled={request.isPending}
                  onClick={() =>
                    request.mutate({
                      kind: 'push',
                      body: { branch: s.branch ?? '', expectedHead: s.head ?? '' },
                    })
                  }
                >
                  <ArrowUp className="size-4" aria-hidden /> {t('git.push')}
                </Button>
              )}
            </div>
          </div>
          <FormError message={errorText(request.error)} />
          {!s.writable && (
            <p className="rounded-lg border border-line px-3 py-2 text-sm text-muted">
              {t('git.readOnly')}{' '}
              <code className="font-mono text-xs">acc-agent git-write &lt;folder&gt; on</code>
            </p>
          )}

          {open.length > 0 && (
            <Card>
              <h2 className="font-medium">{t('approvals.waiting')}</h2>
              <p className="mt-1 text-sm text-muted">{t('approvals.hint')}</p>
              <ul className="mt-3 flex flex-col gap-3">
                {open.map((a) => (
                  <ApprovalItem key={a.id} approval={a} showRepo={false} />
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <TabList
              id={tabsId}
              label={t('git.views')}
              tabs={TABS.map((x) => ({
                key: x.id,
                label: `${t(x.label)}${x.id === 'changes' && s.files.length > 0 ? ` (${s.files.length})` : ''}`,
              }))}
              active={tab}
              onChange={setTab}
              className="mb-4 flex gap-1 border-b border-line"
              tabClass={(selected) =>
                `-mb-px border-b-2 px-3 py-2 text-sm ${selected ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`
              }
            />
            <TabPanel id={tabsId} active={tab}>
              {tab === 'changes' && (
                <div className="flex flex-col gap-6">
                  {s.writable && <BranchSwitcher repoId={id} status={s} />}
                  <Changes key={s.head ?? ''} repoId={id} status={s} />
                </div>
              )}
              {tab === 'history' && <History repoId={id} />}
              {tab === 'tasks' && <Tasks repoId={id} />}
            </TabPanel>
          </Card>

          {recent.length > 0 && (
            <Card>
              <h2 className="font-medium">{t('approvals.recent')}</h2>
              <ul className="mt-3 flex flex-col gap-3">
                {recent.map((a) => (
                  <ApprovalItem key={a.id} approval={a} showRepo={false} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
