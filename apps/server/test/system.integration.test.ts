import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SystemCheck, SystemHealthResponse } from '@acc/contracts';
import { schema } from '@acc/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 6 · M38: system health checks and low-risk maintenance. */

const database = createTestDatabase();
let folder: string;

describe.skipIf(!TEST_DATABASE_URL)('system health (integration)', () => {
  beforeAll(async () => {
    await database.setup();
    folder = await mkdtemp(join(tmpdir(), 'acc-system-'));
  });
  afterAll(async () => {
    await database.close();
    await rm(folder, { recursive: true, force: true });
  });

  it('checks each part and says what needs the owner', async () => {
    await database.reset();
    const app = await buildTestApp(
      database.db,
      {},
      { backups: { dir: folder, databaseUrl: TEST_DATABASE_URL! } },
    );
    const auth = await signedIn(app);
    const health = async () =>
      (
        await app.inject({ method: 'GET', url: '/api/v1/system/health', headers: auth })
      ).json<SystemHealthResponse>();
    const check = (h: SystemHealthResponse, id: SystemCheck['id']) =>
      h.checks.find((c) => c.id === id)!;

    const first = await health();
    expect(first.checks.map((c) => c.id)).toEqual([
      'server',
      'database',
      'disk',
      'backups',
      'computers',
      'providers',
      'failures',
      'budget',
    ]);
    expect(check(first, 'server').facts).toMatchObject({ version: 'test' });
    expect(check(first, 'database')).toMatchObject({ status: 'ok' });
    expect(check(first, 'database').facts.sizeBytes).toBeGreaterThan(0);
    expect(check(first, 'disk').facts.freeBytes).toBeGreaterThan(0);
    // No backup yet: that needs the owner.
    expect(check(first, 'backups')).toMatchObject({
      status: 'error',
      facts: { available: true, lastVerifiedAt: null },
    });
    expect(first.overall).toBe('error');
    expect(check(first, 'computers')).toMatchObject({ status: 'ok', facts: { total: 0 } });
    expect(check(first, 'failures')).toMatchObject({
      status: 'ok',
      facts: { agentRuns: 0, workflowRuns: 0 },
    });
    expect(first.maintenance.last).toBeNull();

    // A checked backup clears it.
    await app.inject({ method: 'POST', url: '/api/v1/backups', headers: auth });
    // Restoring it into a scratch database can take a while on a busy computer.
    const until = Date.now() + 60_000;
    while (Date.now() < until) {
      if (check(await health(), 'backups').status !== 'error') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const after = check(await health(), 'backups');
    expect(after.status).toBe('ok');
    expect(after.facts.lastVerifiedAt).not.toBeNull();
    await app.close();
  }, 90_000);

  it('maintenance removes only what has no use any more', async () => {
    await database.reset();
    const app = await buildTestApp(database.db);
    const auth = await signedIn(app);
    const [owner] = await database.db.select({ id: schema.users.id }).from(schema.users);
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await database.db.insert(schema.sessions).values({
      id: 'expired-session',
      userId: owner!.id,
      expiresAt: old,
    });
    await database.db.insert(schema.devicePairingCodes).values([
      { codeHash: 'old', ownerId: owner!.id, expiresAt: old, createdAt: old },
      // Fresh codes stay, even when used: the owner may still be pairing.
      { codeHash: 'fresh', ownerId: owner!.id, expiresAt: new Date(Date.now() + 60_000) },
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/system/maintenance',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const { run } = res.json<{ run: { actor: string; done: Record<string, number> } }>();
    expect(run.actor).toBe('user');
    expect(run.done.expired_sessions).toBe(1);
    expect(run.done.old_pairing_codes).toBe(1);
    expect(run.done.analyze).toBeGreaterThan(30);
    // The owner's own session still works.
    const health = await app.inject({ method: 'GET', url: '/api/v1/system/health', headers: auth });
    expect(health.statusCode).toBe(200);
    expect(health.json<SystemHealthResponse>().maintenance.last).toMatchObject({ actor: 'user' });
    const codes = await database.db.select().from(schema.devicePairingCodes);
    expect(codes.map((c) => c.codeHash)).toEqual(['fresh']);
    await app.close();
  });
});
