import { DESKTOP_TOOLS, type ScreenTask, usesDesktop } from '@acc/contracts';
import { Bookmark, MonitorPlay, Play } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useAgents, useRun, useSaveAgent, useStartRun } from '../api/agents.js';
import { useDesktopSessions } from '../api/desktop.js';
import { useDevices } from '../api/devices.js';
import { useErrorText, useT } from '../i18n/index.js';
import { RunStatusBadge, useAgentText } from './agents.js';
import { DesktopPanel } from './DesktopPanel.js';
import { Button, FormError } from './ui.js';

const STORE = 'acc.screen.';
const fold = (s: string) => s.trim().toLowerCase();

/** The run started from a block, kept per block so a reload shows it again. */
function storedRun(runKey: string): string | null {
  try {
    return localStorage.getItem(STORE + runKey);
  } catch {
    return null;
  }
}

/**
 * A reply's ```screen block (M52): a task for a screen agent. The owner checks the task and the
 * computer and approves it once with Start; the agent then works on its own while they watch,
 * and asks first before anything that cannot be undone. Pause, take over and stop stay at hand.
 */
export function ScreenTaskCard({
  spec,
  runKey,
  projectId,
}: {
  spec: ScreenTask;
  runKey: string;
  projectId: string | null;
}) {
  const t = useT();
  const [runId, setRunId] = useState(() => storedRun(runKey));
  return (
    <div
      className="my-2 rounded-xl border border-line bg-raised/40 px-3 py-3"
      role="group"
      aria-label={t('screen.title')}
      data-testid="screen-task"
    >
      <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
        <MonitorPlay className="size-3.5" aria-hidden />
        {spec.title ? `${t('screen.title')} · ${spec.title}` : t('screen.title')}
      </p>
      {runId ? (
        <ScreenRun runId={runId} />
      ) : (
        <ScreenTaskForm
          spec={spec}
          projectId={projectId}
          onStarted={(id) => {
            try {
              localStorage.setItem(STORE + runKey, id);
            } catch {
              // Private mode: the run still shows until the page is left.
            }
            setRunId(id);
          }}
        />
      )}
    </div>
  );
}

function ScreenTaskForm({
  spec,
  projectId,
  onStarted,
}: {
  spec: ScreenTask;
  projectId: string | null;
  onStarted: (runId: string) => void;
}) {
  const t = useT();
  const errorText = useErrorText();
  const names = useAgentText();
  const agents = useAgents();
  const devices = useDevices();
  const start = useStartRun();
  const save = useSaveAgent();
  const [task, setTask] = useState(spec.task);
  const [deviceId, setDeviceId] = useState('');
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(spec.title ?? spec.task.slice(0, 60));
  const [savedId, setSavedId] = useState<string | null>(null);

  const screenAgents = (agents.data ?? []).filter((a) => usesDesktop(a.tools));
  const operator = screenAgents.find((a) => a.builtin === 'desktop_operator');
  const asked = spec.agent
    ? screenAgents.find((a) => fold(a.name) === fold(spec.agent ?? ''))
    : undefined;
  const agent = screenAgents.find((a) => a.id === savedId) ?? asked ?? operator;
  const computers = (devices.data ?? []).filter((d) => d.kind === 'agent' && d.online && d.desktop);
  const device = computers.find((d) => d.id === deviceId) ?? computers[0];

  function onSave() {
    if (!operator) return;
    save.mutate(
      {
        id: null,
        body: {
          name: name.trim(),
          description: task.trim().slice(0, 300),
          instructions: `${operator.instructions}\n\nYou were made for this task, from a conversation with the owner:\n${task.trim()}`,
          tools: [...DESKTOP_TOOLS],
        },
      },
      {
        onSuccess: (a) => {
          setSavedId(a.id);
          setSaving(false);
        },
      },
    );
  }

  function onStart() {
    if (!agent || !device) return;
    start.mutate(
      {
        agentId: agent.id,
        body: {
          task: task.trim(),
          deviceId: device.id,
          desktopMode: 'watch',
          ...(projectId && { projectId }),
        },
      },
      { onSuccess: (run) => onStarted(run.id) },
    );
  }

  if (agents.isPending || devices.isPending) {
    return <p className="text-xs text-faint">{t('screen.loading')}</p>;
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">{t('screen.task')}</span>
        <textarea
          className="min-h-20 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-fg"
          value={task}
          maxLength={4000}
          onChange={(e) => setTask(e.target.value)}
        />
      </label>
      {spec.agent && !asked && (
        <p className="text-xs text-faint" role="note">
          {t('screen.agentUnknown', { name: spec.agent })}
        </p>
      )}
      {agent && (
        <p className="text-xs text-muted">
          {t('screen.agent')}: <span className="text-fg">{names.name(agent)}</span>
        </p>
      )}
      {computers.length === 0 ? (
        <p className="text-xs text-warn" role="note">
          {t('screen.noComputer')}
        </p>
      ) : (
        <label className="flex items-center gap-2 text-xs text-muted">
          {t('screen.computer')}
          <select
            className="rounded-lg border border-line bg-bg px-2 py-1 text-sm text-fg"
            value={device?.id ?? ''}
            onChange={(e) => setDeviceId(e.target.value)}
          >
            {computers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="text-xs text-faint">{t('screen.approveOnce')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="px-3 py-1.5 text-xs"
          disabled={!agent || !device || !task.trim() || start.isPending}
          onClick={onStart}
        >
          <Play className="size-3.5" aria-hidden /> {t('screen.start')}
        </Button>
        {!savedId && !saving && operator && (
          <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => setSaving(true)}>
            <Bookmark className="size-3.5" aria-hidden /> {t('screen.save')}
          </Button>
        )}
        {savedId && agent && (
          <span className="text-xs text-muted" role="status">
            {t('screen.saved', { name: agent.name })}
          </span>
        )}
      </div>
      {saving && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs text-muted">{t('screen.agentName')}</span>
            <input
              className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-fg"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <Button
            className="px-3 py-1.5 text-xs"
            disabled={!name.trim() || !task.trim() || save.isPending}
            onClick={onSave}
          >
            {t('screen.saveConfirm')}
          </Button>
          <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => setSaving(false)}>
            {t('screen.cancel')}
          </Button>
        </div>
      )}
      <FormError message={errorText(start.error ?? save.error)} />
    </div>
  );
}

function ScreenRun({ runId }: { runId: string }) {
  const t = useT();
  const run = useRun(runId);
  const sessions = useDesktopSessions();
  const session = sessions.data?.find((s) => s.runId === runId);
  const r = run.data?.run;
  if (!r) return <p className="text-xs text-faint">{t('screen.loading')}</p>;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <RunStatusBadge status={r.status} />
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{r.task}</span>
        <Link
          className="shrink-0 text-xs text-accent hover:underline"
          to={`/activity/runs/${r.id}`}
        >
          {t('screen.openRun')}
        </Link>
      </div>
      {r.status === 'running' && session && <DesktopPanel session={session} link={false} />}
      {r.status !== 'running' && (r.result ?? r.error) && (
        <p
          className={`whitespace-pre-wrap break-words text-xs ${r.error ? 'text-danger' : 'text-fg'}`}
        >
          {r.result ?? r.error}
        </p>
      )}
    </div>
  );
}
