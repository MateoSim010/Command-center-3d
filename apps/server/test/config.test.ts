import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const BASE = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  MASTER_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('loadConfig', () => {
  it('applies safe defaults (localhost binding)', () => {
    const config = loadConfig(BASE);
    expect(config.HOST).toBe('127.0.0.1');
    expect(config.PORT).toBe(3001);
    // Behind no proxy unless told: X-Forwarded-For is not trusted by default.
    expect(config.TRUST_PROXY).toBe(false);
  });

  it('trusts a proxy only when TRUST_PROXY is true', () => {
    expect(loadConfig({ ...BASE, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(loadConfig({ ...BASE, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(() => loadConfig({ ...BASE, TRUST_PROXY: 'maybe' })).toThrow(/TRUST_PROXY/);
  });

  it('refuses to start without a database URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('requires a 32-byte base64 master key', () => {
    expect(() => loadConfig({ ...BASE, MASTER_KEY: undefined })).toThrow(/MASTER_KEY/);
    expect(() =>
      loadConfig({ ...BASE, MASTER_KEY: Buffer.from('too short').toString('base64') }),
    ).toThrow(/MASTER_KEY/);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ ...BASE, PORT: '99999' })).toThrow(/PORT/);
  });
});
