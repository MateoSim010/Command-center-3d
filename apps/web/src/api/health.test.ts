import { describe, expect, it } from 'vitest';
import { fetchHealth } from './health.js';

const healthy = {
  status: 'ok',
  version: '0.0.0',
  checkedAt: new Date().toISOString(),
  components: { api: { status: 'ok' }, database: { status: 'ok', latencyMs: 2 } },
};

const respond = (status: number, body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('fetchHealth', () => {
  it('returns the parsed health on 200', async () => {
    const result = await fetchHealth(respond(200, healthy));
    expect(result).toMatchObject({ kind: 'ok', health: { status: 'ok' } });
  });

  it('still parses a degraded 503 body', async () => {
    const degraded = {
      ...healthy,
      status: 'degraded',
      components: { ...healthy.components, database: { status: 'error', latencyMs: null } },
    };
    const result = await fetchHealth(respond(503, degraded));
    expect(result).toMatchObject({ kind: 'ok', health: { status: 'degraded' } });
  });

  it('reports unreachable on network failure', async () => {
    const result = await fetchHealth(() => Promise.reject(new TypeError('fetch failed')));
    expect(result.kind).toBe('unreachable');
  });

  it('reports unreachable on a malformed body', async () => {
    const result = await fetchHealth(respond(502, { nope: true }));
    expect(result.kind).toBe('unreachable');
  });
});
