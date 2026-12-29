import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, testConfig } from './helpers.js';

/**
 * Runs against a real Postgres (TEST_DATABASE_URL). Skipped when it is not set so that
 * unit tests stay runnable without Docker; CI always sets it.
 */
describe.skipIf(!TEST_DATABASE_URL)('database integration', () => {
  const database = createTestDatabase();

  beforeAll(() => database.setup());
  afterAll(() => database.close());

  it('health endpoint reports the real database as ok', async () => {
    const app = await buildApp({
      config: testConfig,
      db: database.db,
      pingDatabase: database.ping,
      version: 'test',
    });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('has the Phase 0 tables and the pgvector extension', async () => {
    const tables = await database.sql<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'public'`;
    expect(tables.map((t) => t.table_name)).toEqual(
      expect.arrayContaining(['users', 'sessions', 'audit_events']),
    );
    const ext = await database.sql`select 1 from pg_extension where extname = 'vector'`;
    expect(ext).toHaveLength(1);
  });
});
