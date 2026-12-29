import { z } from 'zod';

/*
 * Marketing (Phase 5 · M29, TDR 0032): the product's numbers, the content calendar and the
 * marketing project with its pause switch. The Command Center never publishes anything itself.
 */

export const MARKETING_CHANNELS = [
  'linkedin',
  'google',
  'website',
  'email',
  'print',
  'other',
] as const;
export const MARKETING_ITEM_STATUSES = ['idea', 'draft', 'approved', 'posted'] as const;
export type MarketingChannel = (typeof MARKETING_CHANNELS)[number];
export type MarketingItemStatus = (typeof MARKETING_ITEM_STATUSES)[number];

/** Answers to "Hoe ken je Rondo?" (Rondo core auth.ts HEARD_VIA); unknown ones are kept as text. */
export const HEARD_VIA = [
  'google',
  'linkedin',
  'social',
  'accountant',
  'visit',
  'work',
  'referral',
  'other',
] as const;

const count = z.number().int().nonnegative();

/** What the product sends: counts only, never names (Rondo core admin.ts marketingStats). */
export const productStatsSchema = z.object({
  generatedAt: z.iso.datetime(),
  companies: count,
  byStatus: z.object({
    free: count,
    trial: count,
    active: count,
    overdue: count,
    blocked: count,
  }),
  pro: count,
  users: count,
  newCompanies30: count,
  newUsers30: count,
  revenue30Cents: z.number().int(),
  revenueAllCents: z.number().int(),
  activation: z.object({
    cohort: count,
    published: count,
    team: count,
    swapped: count,
    hours: count,
  }),
  sources: z
    .array(
      z.object({
        source: z.string().max(40).nullable(),
        companies: count,
        published: count,
        paying: count,
      }),
    )
    .max(50),
});
export type ProductStats = z.infer<typeof productStatsSchema>;

export const STATS_ERRORS = ['unauthorized', 'not_found', 'unreachable', 'bad_response'] as const;
export type StatsError = (typeof STATS_ERRORS)[number];

export const marketingStatsResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('not_connected') }),
  z.object({ status: z.literal('ok'), stats: productStatsSchema, fetchedAt: z.iso.datetime() }),
  z.object({ status: z.literal('error'), error: z.enum(STATS_ERRORS) }),
]);
export type MarketingStatsResponse = z.infer<typeof marketingStatsResponseSchema>;

export const marketingSettingsSchema = z.object({
  /** The project with the marketing agents and workflows; its pause switch is the page's. */
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  paused: z.boolean(),
  /** Null until the owner enters it. */
  statsUrl: z.url().nullable(),
  connected: z.boolean(),
  /**
   * SHA-256 (hex) of the connection token. Not a secret: the product stores it to recognise the
   * token, which itself never leaves the Command Center.
   */
  tokenHash: z.string().nullable(),
  /** Agents may read the product's numbers (counts and revenue, never names); off by default (M55). */
  agentsReadNumbers: z.boolean(),
});
export type MarketingSettings = z.infer<typeof marketingSettingsSchema>;
export const marketingSettingsResponseSchema = z.object({ settings: marketingSettingsSchema });

export const updateMarketingSettingsRequestSchema = z
  .object({
    projectId: z.uuid().nullable(),
    agentsReadNumbers: z.boolean(),
    /** Only https, or http on this computer (a local test of the product). */
    statsUrl: z
      .url()
      .max(500)
      .refine(
        (u) => u.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u),
        'Use https (or http://localhost for a local test)',
      ),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateMarketingSettingsRequest = z.input<typeof updateMarketingSettingsRequestSchema>;

export const marketingItemSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  channel: z.enum(MARKETING_CHANNELS),
  status: z.enum(MARKETING_ITEM_STATUSES),
  plannedFor: z.iso.date().nullable(),
  body: z.string(),
  notes: z.string(),
  postedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MarketingItem = z.infer<typeof marketingItemSchema>;

const itemFields = {
  title: z.string().trim().min(1).max(200),
  channel: z.enum(MARKETING_CHANNELS),
  status: z.enum(MARKETING_ITEM_STATUSES),
  plannedFor: z.iso.date().nullable(),
  body: z.string().max(20_000),
  notes: z.string().max(2_000),
};

export const createMarketingItemRequestSchema = z.object({
  ...itemFields,
  status: itemFields.status.default('idea'),
  plannedFor: itemFields.plannedFor.default(null),
  body: itemFields.body.default(''),
  notes: itemFields.notes.default(''),
});
export type CreateMarketingItemRequest = z.input<typeof createMarketingItemRequestSchema>;

export const updateMarketingItemRequestSchema = z
  .object(itemFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateMarketingItemRequest = z.input<typeof updateMarketingItemRequestSchema>;

export const marketingItemResponseSchema = z.object({ item: marketingItemSchema });
export const listMarketingItemsResponseSchema = z.object({ items: z.array(marketingItemSchema) });
