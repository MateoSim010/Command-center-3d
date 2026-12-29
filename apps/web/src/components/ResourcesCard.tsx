import type { Resource, ResourceKind } from '@acc/contracts';
import { BookOpen, Folder, GitBranch, Plus, RefreshCw } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { useDevices } from '../api/devices.js';
import {
  useCreateResource,
  useRemoveResource,
  useResources,
  useSyncResource,
} from '../api/knowledge.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError, TextField } from './ui.js';

const KIND_LABEL: Record<ResourceKind, MessageKey> = {
  obsidian: 'resources.kindObsidian',
  folder: 'resources.kindFolder',
  repository: 'resources.kindRepository',
};
const STATUS_LABEL: Record<Resource['syncStatus'], MessageKey> = {
  never: 'resources.neverSynced',
  ok: 'resources.synced',
  partial: 'resources.partial',
  error: 'resources.failed',
};

function LinkForm({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const t = useT();
  const errorText = useErrorText();
  const devices = useDevices();
  const create = useCreateResource(projectId);
  const online = devices.data?.filter((d) => d.online && d.roots.length > 0) ?? [];
  const [deviceId, setDeviceId] = useState('');
  const [root, setRoot] = useState('');
  const [kind, setKind] = useState<ResourceKind>('obsidian');
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  const device = online.find((d) => d.id === deviceId) ?? online[0];
  const rootName = device?.roots.some((r) => r.name === root)
    ? root
    : (device?.roots[0]?.name ?? '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!device) return;
    try {
      await create.mutateAsync({
        kind,
        deviceId: device.id,
        root: rootName,
        path,
        label: label.trim() || (path ? (path.split('/').pop() ?? rootName) : rootName),
      });
      onDone();
    } catch {
      // Shown below.
    }
  };

  if (devices.isPending) return null;
  if (online.length === 0) {
    return (
      <p className="mt-3 text-sm text-muted">
        {t('resources.noDevice')}{' '}
        <Link to="/settings" className="text-accent">
          {t('resources.openDevices')}
        </Link>
      </p>
    );
  }

  const select =
    'rounded-lg border border-line bg-bg px-2 py-2 text-sm focus:border-accent focus:outline-none';
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="mt-3 flex flex-col gap-3 rounded-lg border border-line p-4"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('resources.kind')}
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ResourceKind)}
            className={select}
          >
            <option value="obsidian">{t('resources.kindObsidian')}</option>
            <option value="folder">{t('resources.kindFolder')}</option>
            <option value="repository">{t('resources.kindRepository')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('resources.computer')}
          <select
            value={device?.id ?? ''}
            onChange={(e) => setDeviceId(e.target.value)}
            className={select}
          >
            {online.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('resources.allowedFolder')}
          <select value={rootName} onChange={(e) => setRoot(e.target.value)} className={select}>
            {device?.roots.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <TextField
        label={t('resources.subfolder')}
        hint={t('resources.subfolderHint')}
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="Projects/Website"
      />
      <TextField
        label={t('resources.label')}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={100}
      />
      <FormError message={errorText(create.error)} />
      <div className="flex gap-2">
        <Button type="submit" disabled={create.isPending}>
          {t('resources.link')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function ResourceRow({ resource, projectId }: { resource: Resource; projectId: string }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const sync = useSyncResource(projectId);
  const remove = useRemoveResource(projectId);
  const Icon =
    resource.kind === 'obsidian' ? BookOpen : resource.kind === 'repository' ? GitBranch : Folder;
  const isRepo = resource.kind === 'repository';
  const location = [resource.root, resource.path].filter(Boolean).join('/');

  return (
    <li className="border-t border-line py-3 first:border-t-0" data-testid="resource">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="size-5 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {isRepo ? (
                <Link
                  to={`/projects/${projectId}/repos/${resource.id}`}
                  className="hover:text-accent"
                >
                  {resource.label}
                </Link>
              ) : (
                resource.label
              )}
            </p>
            <p className="truncate text-xs text-muted">
              {t(KIND_LABEL[resource.kind])} · {resource.deviceName} ·{' '}
              <span className="font-mono">{location}</span>
            </p>
            {!isRepo && (
              <p className="mt-0.5 text-xs text-faint" data-testid="resource-status">
                {t(STATUS_LABEL[resource.syncStatus])}
                {resource.lastSyncedAt &&
                  ` ${relativeTime(resource.lastSyncedAt, new Date(), language)}`}
                {resource.syncStatus !== 'never' &&
                  ` · ${t('resources.notes', { count: resource.documentCount })}`}
                {resource.syncMessage && ` · ${resource.syncMessage}`}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {isRepo ? (
            <Link
              to={`/projects/${projectId}/repos/${resource.id}`}
              className="inline-flex items-center rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium hover:border-accent/60 hover:bg-raised"
            >
              {t('resources.openRepository')}
            </Link>
          ) : (
            <Button
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              disabled={sync.isPending}
              onClick={() => sync.mutate(resource.id)}
            >
              <RefreshCw
                className={`size-3.5 ${sync.isPending ? 'animate-spin' : ''}`}
                aria-hidden
              />
              {sync.isPending ? t('resources.syncing') : t('resources.sync')}
            </Button>
          )}
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(t('resources.confirmUnlink', { label: resource.label }))) {
                remove.mutate(resource.id);
              }
            }}
          >
            {t('resources.unlink')}
          </Button>
        </div>
      </div>
      <FormError message={errorText(sync.error ?? remove.error)} />
    </li>
  );
}

/** Project card: linked vault folders and folders (spec §6.4), with their sync state. */
export function ResourcesCard({ projectId, archived }: { projectId: string; archived: boolean }) {
  const t = useT();
  const errorText = useErrorText();
  const resources = useResources(projectId);
  const [linking, setLinking] = useState(false);

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">{t('resources.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('resources.hint')}</p>
        </div>
        {!archived && !linking && (
          <Button
            variant="ghost"
            className="shrink-0 px-3 py-2 text-sm"
            onClick={() => setLinking(true)}
          >
            <Plus className="size-4" aria-hidden /> {t('resources.add')}
          </Button>
        )}
      </div>
      {linking && <LinkForm projectId={projectId} onDone={() => setLinking(false)} />}
      <FormError message={errorText(resources.error)} />
      {resources.data?.length === 0 && !linking && (
        <p className="mt-2 text-sm text-faint">{t('resources.none')}</p>
      )}
      <ul className="mt-2">
        {resources.data?.map((r) => (
          <ResourceRow key={r.id} resource={r} projectId={projectId} />
        ))}
      </ul>
    </Card>
  );
}
