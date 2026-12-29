import type { ProjectOverview } from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 5 · M22: a project's overview is counted from its own records, and only its owner's. */

const database = createTestDatabase();
let app: FastifyInstance;

describe.skipIf(!TEST_DATABASE_URL)('project overview (integration)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
  });
  afterEach(async () => {
    await app.close();
  });

  it('counts work, failures and this month’s AI costs by purpose', async () => {
    const auth = await signedIn(app);
    const call = (url: string) => app.inject({ method: 'GET', url, headers: auth });
    const me = (await call('/api/v1/auth/me')).json<{ user: { id: string } }>().user.id;
    const projectId = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: auth,
        payload: { name: 'Shop' },
      })
    ).json<{ project: { id: string } }>().project.id;

    const empty = (await call(`/api/v1/projects/${projectId}/overview`)).json<{
      overview: ProjectOverview;
    }>().overview;
    expect(empty).toMatchObject({
      attention: [],
      work: { runsRunning: 0, runsFailed7d: 0, plansActive: 0, workflowRuns7d: 0 },
      knowledge: { folders: 0, repositories: 0, notes: 0, lastSyncedAt: null },
      costs: { chatsUsd: 0, agentsUsd: 0, otherUsd: 0, totalUsd: 0 },
    });

    const run = (status: 'running' | 'succeeded' | 'failed', task: string) => ({
      ownerId: me,
      projectId,
      agentName: 'Developer',
      task,
      status,
      maxSteps: 10,
      budgetUsd: 1,
    });
    const [failed] = await database.db
      .insert(schema.agentRuns)
      .values([
        run('failed', 'Fix checkout'),
        run('running', 'Write docs'),
        run('succeeded', 'Add tests'),
      ])
      .returning();
    await database.db
      .insert(schema.plans)
      .values({ ownerId: me, projectId, goal: 'Launch', status: 'running' });
    const wf = (file: string, status: 'succeeded' | 'failed', minutesAgo: number) => ({
      ownerId: me,
      projectId,
      file,
      hash: 'a'.repeat(64),
      trigger: 'manual' as const,
      status,
      timeoutSec: 60,
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
    });
    const wfRuns = await database.db
      .insert(schema.workflowRuns)
      .values([
        wf('report.ts', 'failed', 30),
        wf('report.ts', 'succeeded', 10), // fixed since: no attention
        wf('backup.py', 'failed', 5),
      ])
      .returning();
    const usage = (cost: number, extra: object = {}) => ({
      ownerId: me,
      projectId,
      provider: 'anthropic',
      model: 'm',
      inputTokens: 1,
      outputTokens: 1,
      costUsd: cost,
      ...extra,
    });
    await database.db
      .insert(schema.usageRecords)
      .values([
        usage(0.25, { agentRunId: failed!.id }),
        usage(0.5),
        usage(0.125, { agentRunId: failed!.id }),
      ]);

    const o = (await call(`/api/v1/projects/${projectId}/overview`)).json<{
      overview: ProjectOverview;
    }>().overview;
    expect(o.work).toEqual({
      runsRunning: 1,
      runsSucceeded7d: 1,
      runsFailed7d: 1,
      plansActive: 1,
      workflowRuns7d: 3,
      workflowFailures7d: 2,
    });
    expect(o.attention.map((a) => [a.kind, a.title])).toEqual([
      ['failed_run', 'Fix checkout'],
      ['failed_workflow', 'backup.py'],
    ]);
    expect(o.attention[1]?.id).toBe(wfRuns[2]?.id);
    expect(o.costs).toMatchObject({
      chatsUsd: 0,
      agentsUsd: 0.375,
      otherUsd: 0.5,
      totalUsd: 0.875,
    });

    expect(
      (await call('/api/v1/projects/00000000-0000-4000-8000-000000000000/overview')).statusCode,
    ).toBe(404);
    // Without a session there is nothing to see.
    const other = await buildTestApp(database.db);
    expect(
      (await other.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/overview` }))
        .statusCode,
    ).toBe(401);
    await other.close();
  });
});
