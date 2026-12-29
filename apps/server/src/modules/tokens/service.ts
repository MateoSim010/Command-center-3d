import { randomBytes } from 'node:crypto';
import {
  API_TOKEN_PREFIX,
  type ApiToken,
  type ApiTokenScope,
  createApiTokenRequestSchema,
  type User,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { hashSessionToken } from '@acc/security';
import { and, asc, count, eq } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';

const { apiTokens, users } = schema;
type Row = typeof apiTokens.$inferSelect;

const MAX_TOKENS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How often "last used" is written for one token, at most. */
const TOUCH_MS = 60_000;

const view = (r: Row): ApiToken => ({
  id: r.id,
  name: r.name,
  scope: r.scope,
  hint: r.hint,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt?.toISOString() ?? null,
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
});

export type TokenService = ReturnType<typeof createTokenService>;

/** Personal access tokens (Phase 6 · M40, TDR 0046). */
export function createTokenService(deps: { db: Database; audit: AuditService }) {
  const { db, audit } = deps;
  const touched = new Map<string, number>();

  async function list(ownerId: string): Promise<ApiToken[]> {
    const rows = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.ownerId, ownerId))
      .orderBy(asc(apiTokens.createdAt));
    return rows.map(view);
  }

  async function create(ownerId: string, input: unknown) {
    const body = createApiTokenRequestSchema.parse(input);
    const [n] = await db
      .select({ n: count() })
      .from(apiTokens)
      .where(eq(apiTokens.ownerId, ownerId));
    if ((n?.n ?? 0) >= MAX_TOKENS) {
      throw new AppError(409, 'too_many_tokens', `At most ${MAX_TOKENS} tokens; remove one first`);
    }
    const secret = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const [row] = await db
      .insert(apiTokens)
      .values({
        ownerId,
        name: body.name,
        scope: body.scope,
        tokenHash: hashSessionToken(secret),
        hint: secret.slice(0, API_TOKEN_PREFIX.length + 4),
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * DAY_MS) : null,
      })
      .returning();
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'token.create',
      targetType: 'api_token',
      targetId: row!.id,
      metadata: { name: body.name, scope: body.scope, expiresInDays: body.expiresInDays },
    });
    return { token: view(row!), secret };
  }

  async function remove(ownerId: string, id: string): Promise<void> {
    const [row] = await db
      .delete(apiTokens)
      .where(and(eq(apiTokens.id, id), eq(apiTokens.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError(404, 'not_found', 'Token not found');
    touched.delete(row.id);
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'token.delete',
      targetType: 'api_token',
      targetId: row.id,
      metadata: { name: row.name },
    });
  }

  /** The owner and scope of a token, or null when it is unknown or expired. */
  async function validate(
    secret: string,
  ): Promise<{ user: User; tokenId: string; scope: ApiTokenScope } | null> {
    if (!secret.startsWith(API_TOKEN_PREFIX) || secret.length > 200) return null;
    const [hit] = await db
      .select({ token: apiTokens, user: users })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.ownerId))
      .where(eq(apiTokens.tokenHash, hashSessionToken(secret)))
      .limit(1);
    if (!hit) return null;
    const now = Date.now();
    if (hit.token.expiresAt && hit.token.expiresAt.getTime() <= now) return null;
    if (now - (touched.get(hit.token.id) ?? 0) > TOUCH_MS) {
      touched.set(hit.token.id, now);
      await db
        .update(apiTokens)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(apiTokens.id, hit.token.id));
    }
    return {
      user: {
        id: hit.user.id,
        email: hit.user.email,
        displayName: hit.user.displayName,
        createdAt: hit.user.createdAt.toISOString(),
      },
      tokenId: hit.token.id,
      scope: hit.token.scope,
    };
  }

  return { list, create, remove, validate };
}
