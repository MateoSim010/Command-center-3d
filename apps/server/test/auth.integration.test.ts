import { authStatusResponseSchema, authUserResponseSchema } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildTestApp,
  createTestDatabase,
  csrf,
  sessionCookie,
  TEST_DATABASE_URL,
  validRegistration,
} from './helpers.js';

describe.skipIf(!TEST_DATABASE_URL)('auth (integration)', () => {
  const database = createTestDatabase();
  let app: FastifyInstance;

  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
  });
  afterEach(() => app.close());

  const register = (payload: object = validRegistration) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/register', headers: csrf, payload });
  const login = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: csrf, payload });
  const status = (cookie?: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/auth/status',
      headers: cookie ? { cookie } : {},
    });

  it('reports setup required until the first account exists', async () => {
    expect(authStatusResponseSchema.parse((await status()).json())).toEqual({
      setupRequired: true,
      user: null,
    });
    await register();
    expect(authStatusResponseSchema.parse((await status()).json()).setupRequired).toBe(false);
  });

  it('registers the first user, normalizes email, and signs them in', async () => {
    const res = await register();
    expect(res.statusCode).toBe(201);
    const { user } = authUserResponseSchema.parse(res.json());
    expect(user.email).toBe('owner@example.com');
    expect(res.body).not.toContain('password');

    const cookie = sessionCookie(res);
    expect(cookie).not.toBeNull();
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: cookie ?? '' },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ user: { id: user.id } });
  });

  it('stores only a hash of the session token and an argon2id password hash', async () => {
    const res = await register();
    const token = sessionCookie(res)?.split('=')[1] ?? '';
    const sessions = await database.sql<{ id: string }[]>`select id from sessions`;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.id).not.toBe(token);
    expect(sessions[0]?.id).toMatch(/^[0-9a-f]{64}$/);
    const [row] = await database.sql<{ password_hash: string }[]>`select password_hash from users`;
    expect(row?.password_hash.startsWith('$argon2id$')).toBe(true);
  });

  it('closes registration after the first account', async () => {
    await register();
    const res = await register({ ...validRegistration, email: 'second@example.com' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'registration_closed' } });
  });

  it('allows only one of several concurrent first registrations', async () => {
    const results = await Promise.all(
      [1, 2, 3].map((i) => register({ ...validRegistration, email: `u${i}@example.com` })),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 403, 403]);
    const [count] = await database.sql<{ n: number }[]>`select count(*)::int as n from users`;
    expect(count?.n).toBe(1);
  });

  it('rejects weak passwords and invalid emails with a 400', async () => {
    const weak = await register({ ...validRegistration, password: 'short' });
    expect(weak.statusCode).toBe(400);
    expect(weak.json()).toMatchObject({ error: { code: 'validation_error' } });
    const bad = await register({ ...validRegistration, email: 'not-an-email' });
    expect(bad.statusCode).toBe(400);
  });

  it('logs in with correct credentials (email case-insensitive)', async () => {
    await register();
    const res = await login({ email: 'OWNER@example.com', password: validRegistration.password });
    expect(res.statusCode).toBe(200);
    expect(sessionCookie(res)).not.toBeNull();
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    await register();
    const wrong = await login({ email: 'owner@example.com', password: 'wrong password!!' });
    const unknown = await login({ email: 'nobody@example.com', password: 'whatever password' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(sessionCookie(wrong)).toBeNull();
  });

  it('logs out: deletes the session and clears the cookie', async () => {
    const cookie = sessionCookie(await register()) ?? '';
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { ...csrf, cookie },
    });
    expect(res.statusCode).toBe(204);
    const sessions = await database.sql`select 1 from sessions`;
    expect(sessions).toHaveLength(0);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('rejects expired sessions and deletes them', async () => {
    const cookie = sessionCookie(await register()) ?? '';
    await database.sql`update sessions set expires_at = now() - interval '1 minute'`;
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
    expect(await database.sql`select 1 from sessions`).toHaveLength(0);
  });

  it('extends sessions that are past half their lifetime', async () => {
    const cookie = sessionCookie(await register()) ?? '';
    await database.sql`update sessions set expires_at = now() + interval '1 day'`;
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(sessionCookie(me)).toBe(cookie);
    const [row] = await database.sql<{ days: number }[]>`
      select extract(epoch from expires_at - now()) / 86400 as days from sessions`;
    expect(Number(row?.days)).toBeGreaterThan(29);
  });

  it('rejects a forged session cookie', async () => {
    await register();
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: 'acc_session=forged-token-value' },
    });
    expect(me.statusCode).toBe(401);
  });

  it('records register, failed login, login and logout in the audit log', async () => {
    const cookie = sessionCookie(await register()) ?? '';
    await login({ email: 'owner@example.com', password: 'wrong password!!' });
    await login({ email: 'owner@example.com', password: validRegistration.password });
    await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { ...csrf, cookie } });

    const fresh = sessionCookie(
      await login({ email: 'owner@example.com', password: validRegistration.password }),
    );
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-events?limit=50',
      headers: { cookie: fresh ?? '' },
    });
    expect(res.statusCode).toBe(200);
    const actions = res.json<{ events: { action: string }[] }>().events.map((e) => e.action);
    expect(actions).toEqual([
      'auth.login',
      'auth.logout',
      'auth.login',
      'auth.login_failed',
      'auth.register',
    ]);
    expect(res.body).not.toContain(validRegistration.password);
  });

  it('requires a session for the audit log', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/audit-events' });
    expect(res.statusCode).toBe(401);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('auth rate limiting (integration)', () => {
  const database = createTestDatabase();

  beforeAll(async () => {
    await database.setup();
    await database.reset();
  });
  afterAll(() => database.close());

  it('returns 429 after too many login attempts from one IP', async () => {
    const app = await buildTestApp(database.db, { AUTH_RATE_LIMIT_MAX: 3 });
    const attempt = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: csrf,
        payload: { email: 'a@example.com', password: 'whatever password' },
      });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await attempt()).statusCode);
    expect(codes).toEqual([401, 401, 401, 429]);
    await app.close();
  });
});
