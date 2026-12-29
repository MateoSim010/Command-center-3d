import { z } from 'zod';

/**
 * Personal access tokens (Phase 6 · M40, spec §27 "Developer SDK"): let the owner's own scripts
 * and tools use the API. A token is shown once; only its hash is stored.
 */

/** read: only GET requests. write: also changes. */
export const API_TOKEN_SCOPES = ['read', 'write'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

/** Tokens start with this, so a leaked one is easy to recognise (and scan for). */
export const API_TOKEN_PREFIX = 'acc_pat_';

export const API_TOKEN_LIFETIMES = [30, 90, 365] as const;

export const apiTokenSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  scope: z.enum(API_TOKEN_SCOPES),
  /** The first characters, to tell tokens apart. */
  hint: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const createApiTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  scope: z.enum(API_TOKEN_SCOPES).default('read'),
  /** Days until it stops working; null = never (not recommended). */
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).default(90),
});
export type CreateApiTokenRequest = z.input<typeof createApiTokenRequestSchema>;

export const createApiTokenResponseSchema = z.object({
  token: apiTokenSchema,
  /** The token itself. Shown this once. */
  secret: z.string().startsWith(API_TOKEN_PREFIX),
});
export const listApiTokensResponseSchema = z.object({ tokens: z.array(apiTokenSchema) });
