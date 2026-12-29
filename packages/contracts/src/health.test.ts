import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health.js';

describe('healthResponseSchema', () => {
  it('accepts a healthy response', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      version: '0.0.0',
      checkedAt: new Date().toISOString(),
      components: { api: { status: 'ok' }, database: { status: 'ok', latencyMs: 3 } },
    });
    expect(parsed.status).toBe('ok');
  });

  it('rejects an unknown status', () => {
    const result = healthResponseSchema.safeParse({
      status: 'fine',
      version: '0.0.0',
      checkedAt: new Date().toISOString(),
      components: { api: { status: 'ok' }, database: { status: 'ok', latencyMs: 3 } },
    });
    expect(result.success).toBe(false);
  });
});
