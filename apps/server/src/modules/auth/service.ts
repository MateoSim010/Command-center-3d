import type { User } from '@acc/contracts';
import { loginRequestSchema, registerRequestSchema } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '@acc/security';
import { eq, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';

const { users, sessions } = schema;

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  user: User;
  token: string;
  expiresAt: Date;
}

export interface ValidatedSession {
  user: User;
  /** Set when the expiry was extended and the cookie must be re-sent. */
  renewedExpiresAt: Date | null;
}

export type AuthService = ReturnType<typeof createAuthService>;

const INVALID_CREDENTIALS = () =>
  new AppError(401, 'invalid_credentials', 'Email or password is incorrect');

export function createAuthService(deps: {
  db: Database;
  audit: AuditService;
  sessionTtlMs: number;
}) {
  const { db, audit, sessionTtlMs } = deps;

  // Verified against when an email is unknown, so response time does not reveal which
  // emails have accounts.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hashPassword('dummy password for timing'));

  async function issueSession(user: User, ctx: RequestContext): Promise<IssuedSession> {
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + sessionTtlMs);
    await db.insert(sessions).values({
      id: hashSessionToken(token),
      userId: user.id,
      expiresAt,
      ip: ctx.ip,
      userAgent: ctx.userAgent?.slice(0, 512) ?? null,
    });
    return { user, token, expiresAt };
  }

  return {
    async setupRequired(): Promise<boolean> {
      const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
      return (row?.n ?? 0) === 0;
    },

    /** Creates the first (and in Phase 1, only) account. Closed once any user exists. */
    async register(input: unknown, ctx: RequestContext): Promise<IssuedSession> {
      const data = registerRequestSchema.parse(input);
      const passwordHash = await hashPassword(data.password);

      const user = await db.transaction(async (tx) => {
        // Serialize concurrent first-run registrations so only one can succeed.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('acc:register'))`);
        const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(users);
        if ((row?.n ?? 0) > 0) {
          throw new AppError(403, 'registration_closed', 'An account already exists');
        }
        const [created] = await tx
          .insert(users)
          .values({ email: data.email, passwordHash, displayName: data.displayName })
          .returning();
        if (!created) throw new Error('insert returned no row');
        return toUser(created);
      });

      await audit.record({
        actorType: 'user',
        actorId: user.id,
        action: 'auth.register',
        targetType: 'user',
        targetId: user.id,
        metadata: { ip: ctx.ip },
      });
      return issueSession(user, ctx);
    },

    async login(input: unknown, ctx: RequestContext): Promise<IssuedSession> {
      const data = loginRequestSchema.parse(input);
      const [row] = await db.select().from(users).where(eq(users.email, data.email)).limit(1);

      const ok = row
        ? await verifyPassword(data.password, row.passwordHash)
        : (await verifyPassword(data.password, await getDummyHash()), false);

      if (!row || !ok) {
        await audit.record({
          actorType: 'system',
          action: 'auth.login_failed',
          targetType: 'user',
          targetId: row?.id ?? null,
          ownerId: row?.id ?? null,
          metadata: { ip: ctx.ip, reason: row ? 'bad_password' : 'unknown_email' },
        });
        throw INVALID_CREDENTIALS();
      }

      const user = toUser(row);
      await audit.record({
        actorType: 'user',
        actorId: user.id,
        action: 'auth.login',
        targetType: 'user',
        targetId: user.id,
        metadata: { ip: ctx.ip },
      });
      return issueSession(user, ctx);
    },

    /** Resolves a cookie token to a user. Expired sessions are deleted. Sliding expiry. */
    async validate(token: string): Promise<ValidatedSession | null> {
      const id = hashSessionToken(token);
      const [row] = await db
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.id, id))
        .limit(1);
      if (!row) return null;

      const now = Date.now();
      if (row.session.expiresAt.getTime() <= now) {
        await db.delete(sessions).where(eq(sessions.id, id));
        return null;
      }

      let renewedExpiresAt: Date | null = null;
      if (row.session.expiresAt.getTime() - now < sessionTtlMs / 2) {
        renewedExpiresAt = new Date(now + sessionTtlMs);
        await db.update(sessions).set({ expiresAt: renewedExpiresAt }).where(eq(sessions.id, id));
      }
      return { user: toUser(row.user), renewedExpiresAt };
    },

    async logout(token: string, userId: string): Promise<void> {
      await db.delete(sessions).where(eq(sessions.id, hashSessionToken(token)));
      await audit.record({
        actorType: 'user',
        actorId: userId,
        action: 'auth.logout',
        targetType: 'user',
        targetId: userId,
      });
    },
  };
}

function toUser(row: typeof users.$inferSelect): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    createdAt: row.createdAt.toISOString(),
  };
}
