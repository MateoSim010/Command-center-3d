import { CSRF_HEADER } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiRequest, ApiRequestError } from './client.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('apiRequest', () => {
  it('sends the CSRF header and JSON body, and validates the response', async () => {
    let seen: RequestInit | undefined;
    const result = await apiRequest('/api/v1/x', {
      method: 'POST',
      body: { a: 1 },
      schema: z.object({ ok: z.boolean() }),
      fetchImpl: (_url, init) => {
        seen = init;
        return Promise.resolve(json(200, { ok: true }));
      },
    });
    expect(result).toEqual({ ok: true });
    const headers = seen?.headers as Record<string, string>;
    expect(headers[CSRF_HEADER]).toBe('1');
    expect(headers['content-type']).toBe('application/json');
    expect(seen?.body).toBe('{"a":1}');
  });

  it('turns API error bodies into ApiRequestError with code and message', async () => {
    const err = await apiRequest('/x', {
      fetchImpl: () =>
        Promise.resolve(json(401, { error: { code: 'invalid_credentials', message: 'Nope' } })),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 401, code: 'invalid_credentials', message: 'Nope' });
  });

  it('reports network failures', async () => {
    const err = await apiRequest('/x', {
      fetchImpl: () => Promise.reject(new TypeError('fetch failed')),
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'network_error' });
  });

  it('rejects responses that do not match the schema', async () => {
    const err = await apiRequest('/x', {
      schema: z.object({ ok: z.boolean() }),
      fetchImpl: () => Promise.resolve(json(200, { ok: 'yes' })),
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'invalid_response' });
  });
});
