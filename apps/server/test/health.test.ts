import { healthResponseSchema } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { noDatabase, testConfig } from './helpers.js';

const build = (pingDatabase: () => Promise<void>) =>
  buildApp({ config: testConfig, db: noDatabase, pingDatabase, version: 'test' });

describe('GET /api/health', () => {
  it('returns 200 and ok when the database responds', async () => {
    const app = await build(async () => {});
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = healthResponseSchema.parse(res.json());
    expect(body.status).toBe('ok');
    expect(body.components.database.status).toBe('ok');
    await app.close();
  });

  it('returns 503 and degraded without leaking error details when the database fails', async () => {
    const app = await build(() =>
      Promise.reject(new Error('password authentication failed for "acc"')),
    );
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(503);
    const body = healthResponseSchema.parse(res.json());
    expect(body.status).toBe('degraded');
    expect(body.components.database).toMatchObject({ status: 'error', message: 'unreachable' });
    expect(res.body).not.toContain('password');
    await app.close();
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const app = await build(async () => {});
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
    await app.close();
  });

  it('rejects state-changing API requests without the CSRF header', async () => {
    const app = await build(async () => {});
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: {} });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'csrf_rejected' } });
    await app.close();
  });
});
