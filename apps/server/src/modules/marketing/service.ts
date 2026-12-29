import { createHash, randomBytes } from 'node:crypto';
import {
  createMarketingItemRequestSchema,
  type MarketingItem,
  type MarketingSettings,
  type MarketingStatsResponse,
  productStatsSchema,
  type StatsError,
  updateMarketingItemRequestSchema,
  updateMarketingSettingsRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { SecretsService } from '../secrets/service.js';

const { marketingItems, marketingSettings, projects } = schema;

const TOKEN_PURPOSE = 'marketing:stats';
/** The product's numbers change slowly; asking once per five minutes is plenty. */
const CACHE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
/** A stats answer is a few kilobytes; anything far bigger is not what we asked for. */
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_ITEMS = 500;

const itemNotFound = () => new AppError(404, 'not_found', 'Marketing item not found');

export type MarketingService = ReturnType<typeof createMarketingService>;

type Fetch = typeof fetch;

/**
 * Marketing (Phase 5 · M29, TDR 0032). Three parts:
 * - the connection to the product: a token made here, stored encrypted, sent as a Bearer token
 *   to the product's stats address; the product only stores its SHA-256;
 * - the product's numbers, counts only, cached for five minutes;
 * - the content calendar, from idea to posted. Nothing is published from here.
 * The page's pause switch is the marketing project's own (projects.paused_at).
 */
export function createMarketingService(deps: {
  db: Database;
  audit: AuditService;
  secrets: SecretsService;
  /** Tests point this at a fake product. */
  fetch?: Fetch;
}) {
  const { db, audit, secrets } = deps;
  const doFetch: Fetch = deps.fetch ?? fetch;
  const cache = new Map<string, { at: number; value: MarketingStatsResponse }>();

  async function row(ownerId: string) {
    const [r] = await db
      .select({
        projectId: marketingSettings.projectId,
        statsUrl: marketingSettings.statsUrl,
        tokenSecretId: marketingSettings.tokenSecretId,
        tokenHash: marketingSettings.tokenHash,
        agentsReadNumbers: marketingSettings.agentsReadNumbers,
        projectName: projects.name,
        pausedAt: projects.pausedAt,
      })
      .from(marketingSettings)
      .leftJoin(projects, eq(projects.id, marketingSettings.projectId))
      .where(eq(marketingSettings.ownerId, ownerId))
      .limit(1);
    return r ?? null;
  }

  async function settings(ownerId: string): Promise<MarketingSettings> {
    const r = await row(ownerId);
    return {
      projectId: r?.projectId ?? null,
      projectName: r?.projectName ?? null,
      paused: Boolean(r?.pausedAt),
      statsUrl: r?.statsUrl ?? null,
      connected: Boolean(r?.tokenSecretId),
      tokenHash: r?.tokenSecretId ? (r.tokenHash ?? null) : null,
      agentsReadNumbers: r?.agentsReadNumbers ?? false,
    };
  }

  async function ensureRow(ownerId: string) {
    await db.insert(marketingSettings).values({ ownerId }).onConflictDoNothing();
  }

  async function ask(url: string, token: string): Promise<MarketingStatsResponse> {
    const fail = (error: StatsError): MarketingStatsResponse => ({ status: 'error', error });
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      return fail('unreachable');
    }
    if (res.status === 401 || res.status === 403) return fail('unauthorized');
    if (res.status === 404) return fail('not_found');
    if (!res.ok) return fail('unreachable');
    const text = await res.text().catch(() => '');
    if (text.length > MAX_RESPONSE_BYTES) return fail('bad_response');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return fail('bad_response');
    }
    const parsed = productStatsSchema.safeParse(json);
    if (!parsed.success) return fail('bad_response');
    return { status: 'ok', stats: parsed.data, fetchedAt: new Date().toISOString() };
  }

  function toItem(r: typeof marketingItems.$inferSelect): MarketingItem {
    return {
      id: r.id,
      title: r.title,
      channel: r.channel,
      status: r.status,
      plannedFor: r.plannedFor,
      body: r.body,
      notes: r.notes,
      postedAt: r.postedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  /** Approving and posting are the owner's decisions about what goes out: both are audited. */
  async function auditStatus(ownerId: string, item: MarketingItem, from: string | null) {
    if (item.status === from) return;
    if (item.status !== 'approved' && item.status !== 'posted') return;
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      action: item.status === 'approved' ? 'marketing.item_approve' : 'marketing.item_posted',
      targetType: 'marketing_item',
      targetId: item.id,
      metadata: { channel: item.channel },
    });
  }

  const service = {
    settings,

    async updateSettings(ownerId: string, input: unknown): Promise<MarketingSettings> {
      const data = updateMarketingSettingsRequestSchema.parse(input);
      if (data.projectId) {
        const [p] = await db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.id, data.projectId), eq(projects.ownerId, ownerId)))
          .limit(1);
        if (!p) throw new AppError(404, 'not_found', 'Project not found');
      }
      await ensureRow(ownerId);
      await db
        .update(marketingSettings)
        .set({
          ...(data.projectId !== undefined && { projectId: data.projectId }),
          ...(data.statsUrl !== undefined && { statsUrl: data.statsUrl }),
          ...(data.agentsReadNumbers !== undefined && {
            agentsReadNumbers: data.agentsReadNumbers,
          }),
          updatedAt: new Date(),
        })
        .where(eq(marketingSettings.ownerId, ownerId));
      cache.delete(ownerId);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'marketing.settings',
        metadata: data,
      });
      return settings(ownerId);
    },

    /**
     * Makes a new connection token (replacing an earlier one) and returns the settings with its
     * SHA-256, which the owner gives the product. The token itself is never returned.
     */
    async connect(ownerId: string): Promise<MarketingSettings> {
      const previous = await row(ownerId);
      if (!previous?.statsUrl) {
        throw new AppError(409, 'stats_address_missing', 'Save the stats address first');
      }
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      await db.transaction(async (tx) => {
        const secretId = await secrets.store(ownerId, TOKEN_PURPOSE, token, tx);
        await tx
          .update(marketingSettings)
          .set({ tokenSecretId: secretId, tokenHash, updatedAt: new Date() })
          .where(eq(marketingSettings.ownerId, ownerId));
        if (previous.tokenSecretId) await secrets.remove(ownerId, previous.tokenSecretId, tx);
      });
      cache.delete(ownerId);
      await audit.record({ actorType: 'user', actorId: ownerId, action: 'marketing.connect' });
      return settings(ownerId);
    },

    async disconnect(ownerId: string): Promise<MarketingSettings> {
      const previous = await row(ownerId);
      if (previous?.tokenSecretId) {
        await db
          .update(marketingSettings)
          .set({ tokenSecretId: null, tokenHash: null, updatedAt: new Date() })
          .where(eq(marketingSettings.ownerId, ownerId));
        await secrets.remove(ownerId, previous.tokenSecretId);
        await audit.record({ actorType: 'user', actorId: ownerId, action: 'marketing.disconnect' });
      }
      cache.delete(ownerId);
      return settings(ownerId);
    },

    /** The product's numbers, at most five minutes old unless `refresh`. */
    async stats(ownerId: string, refresh = false): Promise<MarketingStatsResponse> {
      const r = await row(ownerId);
      if (!r?.tokenSecretId || !r.statsUrl) return { status: 'not_connected' };
      const hit = cache.get(ownerId);
      if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
      const token = await secrets.reveal(ownerId, r.tokenSecretId);
      const value = await ask(r.statsUrl, token);
      // Errors are not kept: the next look tries again.
      if (value.status === 'ok') cache.set(ownerId, { at: Date.now(), value });
      else cache.delete(ownerId);
      return value;
    },

    async listItems(ownerId: string): Promise<MarketingItem[]> {
      const rows = await db
        .select()
        .from(marketingItems)
        .where(eq(marketingItems.ownerId, ownerId))
        .orderBy(sql`${marketingItems.plannedFor} asc nulls last`, asc(marketingItems.createdAt))
        .limit(MAX_ITEMS);
      return rows.map(toItem);
    },

    async createItem(ownerId: string, input: unknown): Promise<MarketingItem> {
      const data = createMarketingItemRequestSchema.parse(input);
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(marketingItems)
        .where(eq(marketingItems.ownerId, ownerId));
      if (n >= MAX_ITEMS) {
        throw new AppError(409, 'too_many', `At most ${MAX_ITEMS} items. Delete old ones first.`);
      }
      const [r] = await db
        .insert(marketingItems)
        .values({
          ownerId,
          ...data,
          postedAt: data.status === 'posted' ? new Date() : null,
        })
        .returning();
      if (!r) throw new Error('insert returned nothing');
      const item = toItem(r);
      await auditStatus(ownerId, item, null);
      return item;
    },

    async updateItem(ownerId: string, id: string, input: unknown): Promise<MarketingItem> {
      const data = updateMarketingItemRequestSchema.parse(input);
      const [current] = await db
        .select()
        .from(marketingItems)
        .where(and(eq(marketingItems.id, id), eq(marketingItems.ownerId, ownerId)))
        .limit(1);
      if (!current) throw itemNotFound();
      const posted =
        data.status === undefined || data.status === current.status
          ? {}
          : { postedAt: data.status === 'posted' ? new Date() : null };
      const [r] = await db
        .update(marketingItems)
        .set({ ...data, ...posted, updatedAt: new Date() })
        .where(eq(marketingItems.id, id))
        .returning();
      if (!r) throw itemNotFound();
      const item = toItem(r);
      await auditStatus(ownerId, item, current.status);
      return item;
    },

    async deleteItem(ownerId: string, id: string): Promise<void> {
      const [r] = await db
        .delete(marketingItems)
        .where(and(eq(marketingItems.id, id), eq(marketingItems.ownerId, ownerId)))
        .returning({ id: marketingItems.id, title: marketingItems.title });
      if (!r) throw itemNotFound();
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'marketing.item_delete',
        targetType: 'marketing_item',
        targetId: r.id,
      });
    },
  };

  /** For the Marketing agent (M55): read the calendar, add drafts, and (if allowed) the numbers. */
  const tools = {
    async calendar(ownerId: string): Promise<string> {
      const items = await service.listItems(ownerId);
      if (!items.length) return 'The content calendar is empty.';
      return items
        .map(
          (i) =>
            `## ${i.title}\n${i.channel} · ${i.status} · ${i.plannedFor ?? 'no day yet'}${i.postedAt ? ` · posted ${i.postedAt.slice(0, 10)}` : ''}\n${i.body.slice(0, 1500)}`,
        )
        .join('\n\n');
    },

    async draft(
      ownerId: string,
      runId: string,
      input: {
        title: string;
        channel: MarketingItem['channel'];
        body: string;
        planned_for?: string | undefined;
        notes?: string | undefined;
      },
    ): Promise<string> {
      const item = await service.createItem(ownerId, {
        title: input.title,
        channel: input.channel,
        status: 'draft',
        plannedFor: input.planned_for ?? null,
        body: input.body,
        notes: [input.notes, `Drafted by an agent (run ${runId.slice(0, 8)}).`]
          .filter(Boolean)
          .join('\n'),
      });
      await audit.record({
        actorType: 'agent',
        actorId: runId,
        ownerId,
        action: 'marketing.item_draft',
        targetType: 'marketing_item',
        targetId: item.id,
        metadata: { channel: item.channel },
      });
      return `Added "${item.title}" to the content calendar as a draft. The owner approves and posts it.`;
    },

    async numbers(ownerId: string): Promise<string> {
      const r = await row(ownerId);
      if (!r?.agentsReadNumbers) {
        return 'The owner has not allowed agents to read the product numbers (Marketing page). Work without them and do not guess numbers.';
      }
      const res = await service.stats(ownerId);
      if (res.status === 'not_connected') return 'The product is not connected yet.';
      if (res.status === 'error') return `The numbers could not be fetched (${res.error}).`;
      const s = res.stats;
      const euro = (c: number) => `€${(c / 100).toFixed(2)}`;
      return [
        `Numbers of ${s.generatedAt.slice(0, 10)} (counts only):`,
        `Companies ${s.companies}: free ${s.byStatus.free}, trial ${s.byStatus.trial}, paying ${s.byStatus.active}, overdue ${s.byStatus.overdue}, blocked ${s.byStatus.blocked}; Pro ${s.pro}.`,
        `Users ${s.users}. Last 30 days: ${s.newCompanies30} new companies, ${s.newUsers30} new users, revenue ${euro(s.revenue30Cents)} (all time ${euro(s.revenueAllCents)}).`,
        `Activation of the ${s.activation.cohort} companies of the last 90 days: roster published within 14 days ${s.activation.published}, at least 2 team members joined ${s.activation.team}, a shift swapped ${s.activation.swapped}, hours confirmed ${s.activation.hours}.`,
        'How new companies (last 90 days) heard of it (companies · published a roster · paying):',
        ...s.sources.map(
          (x) => `- ${x.source ?? 'unknown'}: ${x.companies} · ${x.published} · ${x.paying}`,
        ),
      ].join('\n');
    },
  };

  return { ...service, tools };
}
