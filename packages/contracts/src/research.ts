import { z } from 'zod';
import { agentRunSchema, RUN_LIMITS } from './agents.js';

/**
 * Research (Phase 5 · M27, spec §15): a web researcher agent searches, reads public pages and
 * hands in a structured report. Every page it read is kept as a source (text snapshot and hash),
 * every quote in the report is checked against its source by the server, and the whole record
 * can be exported. Web content is untrusted data: it never becomes instructions.
 */

export const RESEARCH_KINDS = [
  'general',
  'scientific',
  'technical',
  'market',
  'product',
  'fact_check',
] as const;
export const researchKindSchema = z.enum(RESEARCH_KINDS);
export type ResearchKind = z.infer<typeof researchKindSchema>;

// ── Search provider ────────────────────────────────────────────────────────────────────────

/** SearXNG: the owner's own instance (free, private). Brave and Tavily: an API key. */
export const SEARCH_PROVIDERS = ['searxng', 'brave', 'tavily'] as const;
export const searchProviderSchema = z.enum(SEARCH_PROVIDERS);
export type SearchProvider = z.infer<typeof searchProviderSchema>;

export const searchSettingsSchema = z.object({
  provider: searchProviderSchema,
  /** SearXNG's address; null for the others. */
  baseUrl: z.string().nullable(),
  /** Last four characters of the API key, for recognition. */
  keyHint: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type SearchSettings = z.infer<typeof searchSettingsSchema>;

export const searchSettingsResponseSchema = z.object({
  settings: searchSettingsSchema.nullable(),
});

export const setSearchSettingsRequestSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('searxng'),
    baseUrl: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .transform((u) => u.replace(/\/+$/, '')),
  }),
  z.object({ provider: z.literal('brave'), apiKey: z.string().trim().min(8).max(500) }),
  z.object({ provider: z.literal('tavily'), apiKey: z.string().trim().min(8).max(500) }),
]);
export type SetSearchSettingsRequest = z.input<typeof setSearchSettingsRequestSchema>;

/** One search result, as the provider gave it. */
export const searchResultSchema = z.object({
  url: z.string(),
  title: z.string(),
  snippet: z.string(),
  published: z.string().nullable(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

// ── Sources ────────────────────────────────────────────────────────────────────────────────

/** What a source's address says about it, worked out by the server, not by a model. */
export const SOURCE_KINDS = ['government', 'education', 'scholarly', 'reference', 'other'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const sourceSignalsSchema = z.object({
  https: z.boolean(),
  kind: z.enum(SOURCE_KINDS),
  /** Publication date found in the page (meta tags), ISO date, or null. */
  published: z.string().nullable(),
  words: z.number().int(),
});
export type SourceSignals = z.infer<typeof sourceSignalsSchema>;

export const researchSourceSchema = z.object({
  /** Its number in this research: cited as [n]. */
  n: z.number().int(),
  url: z.string(),
  /** Where the page ended up after redirects. */
  finalUrl: z.string(),
  title: z.string(),
  domain: z.string(),
  fetchedAt: z.iso.datetime(),
  /** SHA-256 of the text as read: shows later whether a page changed. */
  contentHash: z.string(),
  signals: sourceSignalsSchema,
  /** The model's rating in the report (1 weak … 5 strong), with its reason. */
  rating: z.number().int().min(1).max(5).nullable(),
  ratingReason: z.string().nullable(),
  /** How many findings cite it with a quote that was found in the page. */
  verifiedCitations: z.number().int(),
  /** Against the previous run of the same schedule: a new page, the same page changed, or not. */
  change: z.enum(['new', 'changed', 'same']).nullable(),
});
export type ResearchSource = z.infer<typeof researchSourceSchema>;

// ── Report ─────────────────────────────────────────────────────────────────────────────────

export const FACT_CHECK_VERDICTS = [
  'true',
  'mostly_true',
  'mixed',
  'mostly_false',
  'false',
  'unverifiable',
] as const;

/** What the researcher hands in (the input of its submit_report tool). */
export const researchReportSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(6000),
  findings: z
    .array(
      z.object({
        claim: z.string().trim().min(1).max(2000),
        confidence: z.enum(['high', 'medium', 'low']),
        citations: z
          .array(
            z.object({
              source: z.number().int().min(1).describe('The source number [n] from read_web_page'),
              quote: z
                .string()
                .trim()
                .min(8)
                .max(600)
                .describe('Exact words copied from that page that support the claim'),
            }),
          )
          .min(1)
          .max(6),
      }),
    )
    .min(1)
    .max(30),
  contradictions: z
    .array(
      z.object({
        about: z.string().trim().min(1).max(500),
        sources: z.array(z.number().int().min(1)).min(2).max(6),
        explanation: z.string().trim().min(1).max(2000),
      }),
    )
    .max(15)
    .default([]),
  source_ratings: z
    .array(
      z.object({
        source: z.number().int().min(1),
        rating: z.number().int().min(1).max(5),
        reason: z.string().trim().min(1).max(500),
      }),
    )
    .max(60)
    .default([]),
  open_questions: z.array(z.string().trim().min(1).max(500)).max(15).default([]),
  /** Fact checks only. */
  verdict: z.enum(FACT_CHECK_VERDICTS).optional(),
});
export type ResearchReport = z.infer<typeof researchReportSchema>;

export const CITATION_STATES = ['verified', 'not_found', 'unknown_source'] as const;
export type CitationState = (typeof CITATION_STATES)[number];

/** The server's check of each quote, in the order of findings and their citations. */
export const reportVerificationSchema = z.object({
  citations: z.array(z.array(z.enum(CITATION_STATES))),
  verified: z.number().int(),
  total: z.number().int(),
  /** Findings without a single verified quote. */
  unsupported: z.number().int(),
});
export type ReportVerification = z.infer<typeof reportVerificationSchema>;

// ── Research ───────────────────────────────────────────────────────────────────────────────

export const researchSchema = z.object({
  /** The research is its agent run: same id. */
  id: z.uuid(),
  question: z.string(),
  kind: researchKindSchema,
  run: agentRunSchema,
  report: researchReportSchema.nullable(),
  verification: reportVerificationSchema.nullable(),
  sourceCount: z.number().int(),
  /** The schedule it belongs to (scheduled monitoring), if any. */
  monitorId: z.uuid().nullable(),
  /** Where the owner saved it as a note. */
  savedNote: z.object({ resourceId: z.uuid().nullable(), path: z.string() }).nullable(),
  createdAt: z.iso.datetime(),
});
export type Research = z.infer<typeof researchSchema>;

// ── Scheduled monitoring ───────────────────────────────────────────────────────────────────

export const MONITOR_INTERVALS = ['daily', 'weekly'] as const;
export const monitorIntervalSchema = z.enum(MONITOR_INTERVALS);
export type MonitorInterval = z.infer<typeof monitorIntervalSchema>;

export const researchMonitorSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  question: z.string(),
  kind: researchKindSchema,
  every: monitorIntervalSchema,
  budgetUsd: z.number(),
  nextRunAt: z.iso.datetime(),
  lastError: z.string().nullable(),
  /** Research runs made by this schedule so far, and the latest. */
  runs: z.number().int(),
  latestId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type ResearchMonitor = z.infer<typeof researchMonitorSchema>;

/** Repeat this research on a schedule (every), or stop repeating it (null). */
export const setMonitorRequestSchema = z.object({ every: monitorIntervalSchema.nullable() });
export const monitorResponseSchema = z.object({ monitor: researchMonitorSchema.nullable() });
export const listMonitorsResponseSchema = z.object({ monitors: z.array(researchMonitorSchema) });

/** Save the report as a new note in a vault or folder of the research's project. */
export const saveNoteRequestSchema = z.object({ resourceId: z.uuid() });

export const startResearchRequestSchema = z.object({
  projectId: z.uuid(),
  question: z.string().trim().min(3).max(4000),
  kind: researchKindSchema.default('general'),
  maxSteps: z.number().int().min(1).max(RUN_LIMITS.maxSteps).default(25),
  budgetUsd: z.number().min(0.01).max(RUN_LIMITS.maxBudgetUsd).default(1),
});
export type StartResearchRequest = z.input<typeof startResearchRequestSchema>;

export const listResearchQuerySchema = z.object({
  projectId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const researchResponseSchema = z.object({ research: researchSchema });
export const listResearchResponseSchema = z.object({ research: z.array(researchSchema) });
export const researchDetailResponseSchema = z.object({
  research: researchSchema,
  sources: z.array(researchSourceSchema),
  /** Against the previous run of the same schedule. */
  comparison: z
    .object({
      previousId: z.uuid(),
      previousAt: z.iso.datetime(),
      newSources: z.number().int(),
      changedSources: z.number().int(),
      goneSources: z.number().int(),
    })
    .nullable(),
  /** The schedule, while it repeats. */
  monitor: researchMonitorSchema.nullable(),
});
export type ResearchDetail = z.infer<typeof researchDetailResponseSchema>;
