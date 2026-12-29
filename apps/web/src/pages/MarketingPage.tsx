import {
  HEARD_VIA,
  MARKETING_CHANNELS,
  MARKETING_ITEM_STATUSES,
  type MarketingChannel,
  type MarketingItem,
  type MarketingItemStatus,
  type MarketingSettings,
  type ProductStats,
} from '@acc/contracts';
import { Check, Copy, Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  useConnectMarketing,
  useCreateMarketingItem,
  useDeleteMarketingItem,
  useDisconnectMarketing,
  useMarketingItems,
  useMarketingSettings,
  useMarketingStats,
  usePauseMarketing,
  useRefreshMarketingStats,
  useUpdateMarketingItem,
  useUpdateMarketingSettings,
} from '../api/marketing.js';
import { useProjects } from '../api/projects.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

const LOCALE: Record<string, string> = { nl: 'nl-NL', de: 'de-DE' };

function euro(cents: number, language: string) {
  return new Intl.NumberFormat(LOCALE[language] ?? 'en-GB', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-xl border border-line px-3 py-2" data-testid="marketing-tile">
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-faint">{label}</p>
      {sub && <p className="text-xs text-faint">{sub}</p>}
    </div>
  );
}

/** Copies text and says so for a moment. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      className="px-2.5 py-1.5"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      {done ? t('marketing.copied') : label}
    </Button>
  );
}

function Numbers({ settings }: { settings: MarketingSettings }) {
  const t = useT();
  const { language } = usePreferences();
  const stats = useMarketingStats(settings.connected);
  const refresh = useRefreshMarketingStats();
  const data = refresh.data ?? stats.data;

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{t('marketing.numbers')}</h2>
        {settings.connected && (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending}
            aria-label={t('marketing.refresh')}
          >
            <RefreshCw
              className={`size-4 ${refresh.isPending ? 'animate-spin' : ''}`}
              aria-hidden
            />
          </Button>
        )}
      </div>
      {!settings.connected || data?.status === 'not_connected' ? (
        <p className="mt-2 text-sm text-muted">{t('marketing.notConnected')}</p>
      ) : !data ? (
        <p className="mt-2 text-sm text-faint">{t('app.loading')}</p>
      ) : data.status === 'error' ? (
        <p role="alert" className="mt-2 text-sm text-warn" data-testid="marketing-stats-error">
          {t(`marketing.statsError.${data.error}` as MessageKey)}
        </p>
      ) : (
        <StatsView stats={data.stats} fetchedAt={data.fetchedAt} language={language} />
      )}
    </Card>
  );
}

function StatsView({
  stats,
  fetchedAt,
  language,
}: {
  stats: ProductStats;
  fetchedAt: string;
  language: string;
}) {
  const t = useT();
  const a = stats.activation;
  const steps: [MessageKey, number][] = [
    ['marketing.act.published', a.published],
    ['marketing.act.team', a.team],
    ['marketing.act.swapped', a.swapped],
    ['marketing.act.hours', a.hours],
  ];
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile
          label={t('marketing.tile.new')}
          value={stats.newCompanies30}
          sub={t('marketing.tile.ofTotal', { total: stats.companies })}
        />
        <Tile label={t('marketing.tile.trial')} value={stats.byStatus.trial} />
        <Tile
          label={t('marketing.tile.paying')}
          value={stats.byStatus.active}
          sub={t('marketing.tile.pro', { count: stats.pro })}
        />
        <Tile
          label={t('marketing.tile.revenue')}
          value={euro(stats.revenue30Cents, language)}
          sub={t('marketing.tile.revenueAll', { total: euro(stats.revenueAllCents, language) })}
        />
      </div>

      <h3 className="mt-5 text-sm font-medium">{t('marketing.activation', { count: a.cohort })}</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {steps.map(([key, n]) => {
          const pct = a.cohort ? Math.round((n / a.cohort) * 100) : 0;
          return (
            <li key={key}>
              <div className="flex justify-between gap-3 text-sm">
                <span>{t(key)}</span>
                <span className="shrink-0 text-faint tabular-nums">
                  {pct}% · {n}/{a.cohort}
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden>
                <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </div>
            </li>
          );
        })}
      </ul>

      <h3 className="mt-5 text-sm font-medium">{t('marketing.sources')}</h3>
      {stats.sources.length === 0 ? (
        <p className="mt-1 text-sm text-faint">{t('marketing.sourcesEmpty')}</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-sm" data-testid="marketing-sources">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th scope="col" className="py-1 pr-3 font-normal">
                  {t('marketing.source')}
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">
                  {t('marketing.sourceNew')}
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">
                  {t('marketing.sourcePublished')}
                </th>
                <th scope="col" className="py-1 text-right font-normal">
                  {t('marketing.sourcePaying')}
                </th>
              </tr>
            </thead>
            <tbody>
              {stats.sources.map((s) => (
                <tr key={s.source ?? 'none'} className="border-t border-line">
                  <td className="py-1.5 pr-3">
                    {s.source === null ? (
                      <span className="text-faint">{t('marketing.sourceNone')}</span>
                    ) : (HEARD_VIA as readonly string[]).includes(s.source) ? (
                      t(`marketing.heard.${s.source}` as MessageKey)
                    ) : (
                      s.source
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{s.companies}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{s.published}</td>
                  <td className="py-1.5 text-right tabular-nums">{s.paying}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-faint">
        {t('marketing.fetched', { when: relativeTime(fetchedAt, new Date(), language) })}
      </p>
    </>
  );
}

function ItemForm({
  initial,
  onSubmit,
  onCancel,
  pending,
  error,
}: {
  initial?: MarketingItem;
  onSubmit: (v: {
    title: string;
    channel: MarketingChannel;
    plannedFor: string | null;
    body: string;
    notes: string;
  }) => void;
  onCancel: () => void;
  pending: boolean;
  error: unknown;
}) {
  const t = useT();
  const errorText = useErrorText();
  const [title, setTitle] = useState(initial?.title ?? '');
  const [channel, setChannel] = useState<MarketingChannel>(initial?.channel ?? 'linkedin');
  const [plannedFor, setPlannedFor] = useState(initial?.plannedFor ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ title, channel, plannedFor: plannedFor || null, body, notes });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <TextField
        label={t('marketing.item.title')}
        required
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('marketing.item.channel')}
          <select
            className={fieldClass}
            value={channel}
            onChange={(e) => setChannel(e.target.value as MarketingChannel)}
          >
            {MARKETING_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {t(`marketing.channel.${c}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <TextField
          label={t('marketing.item.planned')}
          type="date"
          value={plannedFor}
          onChange={(e) => setPlannedFor(e.target.value)}
        />
      </div>
      <label className="flex flex-col gap-1.5 text-sm text-muted">
        {t('marketing.item.body')}
        <textarea
          className={`${fieldClass} min-h-32`}
          maxLength={20_000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <TextField
        label={t('marketing.item.notes')}
        maxLength={2_000}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <FormError message={errorText(error)} />
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {t('common.save')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

const NEXT: Record<MarketingItemStatus, MarketingItemStatus | null> = {
  idea: 'draft',
  draft: 'approved',
  approved: 'posted',
  posted: null,
};

function ItemCard({ item }: { item: MarketingItem }) {
  const t = useT();
  const { language } = usePreferences();
  const update = useUpdateMarketingItem();
  const remove = useDeleteMarketingItem();
  const [editing, setEditing] = useState(false);
  const next = NEXT[item.status];

  if (editing) {
    return (
      <li className="rounded-xl border border-accent/50 p-3">
        <ItemForm
          initial={item}
          pending={update.isPending}
          error={update.error}
          onCancel={() => setEditing(false)}
          onSubmit={(v) =>
            update.mutate({ id: item.id, ...v }, { onSuccess: () => setEditing(false) })
          }
        />
      </li>
    );
  }
  return (
    <li
      className="flex flex-col gap-2 rounded-xl border border-line p-3"
      data-testid="marketing-item"
    >
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="text-left text-sm font-medium hover:text-accent"
      >
        {item.title}
      </button>
      <p className="text-xs text-faint">
        {t(`marketing.channel.${item.channel}` as MessageKey)}
        {item.plannedFor &&
          ` · ${new Date(`${item.plannedFor}T12:00:00`).toLocaleDateString(LOCALE[language] ?? 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`}
      </p>
      {item.notes && <p className="text-xs text-muted">{item.notes}</p>}
      <div className="flex flex-wrap gap-1.5">
        {next && (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5"
            disabled={update.isPending}
            onClick={() => update.mutate({ id: item.id, status: next })}
          >
            {t(`marketing.to.${next}` as MessageKey)}
          </Button>
        )}
        {item.body && <CopyButton text={item.body} label={t('marketing.copy')} />}
        <Button
          variant="ghost"
          className="px-2.5 py-1.5"
          aria-label={t('marketing.delete', { title: item.title })}
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(t('marketing.deleteConfirm', { title: item.title })))
              remove.mutate(item.id);
          }}
        >
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

function Calendar() {
  const t = useT();
  const errorText = useErrorText();
  const items = useMarketingItems();
  const create = useCreateMarketingItem();
  const [adding, setAdding] = useState(false);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-medium">{t('marketing.calendar')}</h2>
          <p className="text-xs text-faint">{t('marketing.calendarHint')}</p>
        </div>
        {!adding && (
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" aria-hidden /> {t('marketing.add')}
          </Button>
        )}
      </div>
      {adding && (
        <div className="mt-4 rounded-xl border border-line p-3">
          <ItemForm
            pending={create.isPending}
            error={create.error}
            onCancel={() => setAdding(false)}
            onSubmit={(v) => create.mutate(v, { onSuccess: () => setAdding(false) })}
          />
        </div>
      )}
      {items.isError ? (
        <FormError message={errorText(items.error)} />
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {MARKETING_ITEM_STATUSES.map((status) => {
            const list = (items.data ?? []).filter((i) => i.status === status);
            return (
              <section key={status} aria-label={t(`marketing.status.${status}` as MessageKey)}>
                <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">
                  {t(`marketing.status.${status}` as MessageKey)} · {list.length}
                </h3>
                <ul className="flex flex-col gap-2">
                  {list.map((i) => (
                    <ItemCard key={i.id} item={i} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function Setup({ settings }: { settings: MarketingSettings }) {
  const t = useT();
  const errorText = useErrorText();
  const projects = useProjects();
  const update = useUpdateMarketingSettings();
  const connect = useConnectMarketing();
  const disconnect = useDisconnectMarketing();
  const [url, setUrl] = useState(settings.statsUrl ?? '');

  return (
    <Card>
      <h2 className="font-medium">{t('marketing.setup')}</h2>
      <div className="mt-4 flex flex-col gap-4">
        <label className="flex flex-col gap-1.5 text-sm text-muted">
          {t('marketing.project')}
          <select
            className={fieldClass}
            value={settings.projectId ?? ''}
            onChange={(e) => update.mutate({ projectId: e.target.value || null })}
          >
            <option value="">{t('marketing.projectNone')}</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="text-xs text-faint">{t('marketing.projectHint')}</span>
        </label>

        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            update.mutate({ statsUrl: url });
          }}
        >
          <TextField
            label={t('marketing.statsUrl')}
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          {url !== (settings.statsUrl ?? '') && (
            <div>
              <Button type="submit" variant="ghost" disabled={update.isPending}>
                {t('common.save')}
              </Button>
            </div>
          )}
        </form>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={settings.agentsReadNumbers}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ agentsReadNumbers: e.target.checked })}
          />
          <span>
            {t('marketing.agentsRead')}
            <span className="block text-xs text-faint">{t('marketing.agentsReadHint')}</span>
          </span>
        </label>
        <FormError message={errorText(update.error)} />

        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <h3 className="text-sm font-medium">{t('marketing.connection')}</h3>
          {settings.connected && settings.tokenHash ? (
            <>
              <p className="text-sm text-muted">{t('marketing.connectedHint')}</p>
              <code
                className="block break-all rounded-lg border border-line bg-bg px-3 py-2 text-xs"
                data-testid="marketing-token-hash"
              >
                {settings.tokenHash}
              </code>
              <div className="flex flex-wrap gap-2">
                <CopyButton text={settings.tokenHash} label={t('marketing.copyHash')} />
                <Button
                  variant="ghost"
                  onClick={() => connect.mutate(undefined)}
                  disabled={connect.isPending}
                >
                  {t('marketing.newToken')}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => disconnect.mutate(undefined)}
                  disabled={disconnect.isPending}
                >
                  {t('marketing.disconnect')}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted">
                {t(settings.statsUrl ? 'marketing.connectHint' : 'marketing.addressFirst')}
              </p>
              <div>
                <Button
                  onClick={() => connect.mutate(undefined)}
                  disabled={connect.isPending || !settings.statsUrl}
                >
                  {t('marketing.connect')}
                </Button>
              </div>
            </>
          )}
          <FormError message={errorText(connect.error ?? disconnect.error)} />
        </div>
      </div>
    </Card>
  );
}

/**
 * Marketing (Phase 5 · M29, TDR 0032): the product's numbers (counts only, no tracking), the
 * content calendar from idea to posted, and the pause switch of the marketing project. Nothing
 * is published from here: the owner posts, then marks it posted.
 */
export function MarketingPage() {
  const t = useT();
  const errorText = useErrorText();
  const settings = useMarketingSettings();
  const pause = usePauseMarketing();
  const s = settings.data;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('marketing.title')}</h1>
          <p className="text-sm text-muted">{t('marketing.subtitle')}</p>
        </div>
        {s?.projectId && (
          <Button
            variant={s.paused ? 'primary' : 'ghost'}
            disabled={pause.isPending}
            onClick={() => pause.mutate({ projectId: s.projectId!, paused: !s.paused })}
            data-testid="marketing-pause"
          >
            {s.paused ? (
              <Play className="size-4" aria-hidden />
            ) : (
              <Pause className="size-4" aria-hidden />
            )}
            {s.paused ? t('marketing.resume') : t('marketing.pause')}
          </Button>
        )}
      </div>
      {s?.paused && (
        <p
          role="status"
          className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn"
        >
          {t('marketing.pausedNote', { project: s.projectName ?? '' })}
        </p>
      )}
      <FormError message={errorText(pause.error ?? settings.error)} />
      {!s ? (
        <p className="text-sm text-faint">{t('app.loading')}</p>
      ) : (
        <>
          <Numbers settings={s} />
          <Calendar />
          <Setup key={s.statsUrl} settings={s} />
        </>
      )}
    </div>
  );
}
