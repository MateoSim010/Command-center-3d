import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import { type MockAnthropic, startMockAnthropic } from '@acc/ai/testing';
import {
  type Approval,
  listWorkflowsResponseSchema,
  type WorkflowRun,
  type WorkflowPackage,
  workflowRunResponseSchema,
  type WorkflowTrigger,
  workflowSourceResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  recoverInterruptedWorkflowRuns,
  type WorkflowService,
} from '../src/modules/workflows/service.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 4 · M16: workflows are scripts in a repository's workflows/ folder that run on the
 * owner's computer without AI. Each new version is approved once. Real local agent, real Node.
 */

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let repo: string;
let repositoryId: string;
let services: { workflows: WorkflowService };
let mock: MockAnthropic;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const SUM = [
  '// Adds the numbers it is given.',
  'const { numbers } = JSON.parse(process.env.ACC_WORKFLOW_INPUT);',
  'const total = numbers.reduce((a, b) => a + b, 0);',
  'console.log(`adding ${numbers.length} numbers`);',
  'console.log(`::result::${JSON.stringify({ total })}`);',
  '',
].join('\n');
const FAIL = '// Always fails.\nconsole.error("boom");\nprocess.exit(3);\n';
const SLOW = '// Waits.\nsetTimeout(() => {}, 60_000);\n';

describe.skipIf(!TEST_DATABASE_URL)('workflows (integration)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-workflows-'));
    repo = path.join(base, 'app');
    await mkdir(path.join(repo, 'workflows'), { recursive: true });
    await writeFile(path.join(repo, 'workflows', 'sum.mjs'), SUM);
    await writeFile(path.join(repo, 'workflows', 'fail.mjs'), FAIL);
    await writeFile(path.join(repo, 'workflows', 'slow.mjs'), SLOW);
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    await database.reset();
    mock = await startMockAnthropic({
      turn: () => ({
        toolUses: [
          {
            name: 'submit_workflow',
            input: {
              code: '// Says hi.\nconsole.log("::result::" + JSON.stringify("hi"));\n',
              summary: 'Prints a greeting as its result.',
            },
          },
        ],
      }),
    });
    app = await buildTestApp(
      database.db,
      {},
      {
        onServices: (s) => (services = s),
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
      },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await mock.close();
    // Windows keeps a folder busy until the script that ran in it has fully stopped.
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  function call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  }

  async function setup(workflows = true) {
    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Laptop', platform: 'linux' },
      })
    ).json<{ device: { id: string }; token: string }>();
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [{ name: 'app', path: repo, ...(workflows ? { workflows } : {}) }],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    const projectId = (await call('POST', '/api/v1/projects', { name: 'App' })).json<{
      project: { id: string };
    }>().project.id;
    repositoryId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'repository',
        deviceId: paired.device.id,
        root: 'app',
        label: 'App repo',
      })
    ).json<{ resource: { id: string } }>().resource.id;
  }

  const list = async () =>
    listWorkflowsResponseSchema.parse((await call('GET', '/api/v1/workflows')).json());
  const start = (file: string, hash: string, input?: unknown, extra: object = {}) =>
    call('POST', `/api/v1/resources/${repositoryId}/workflows/runs`, {
      file,
      hash,
      ...(input !== undefined && { input }),
      ...extra,
    });
  async function settled(id: string) {
    for (let i = 0; i < 400; i++) {
      const run = workflowRunResponseSchema.parse(
        (await call('GET', `/api/v1/workflow-runs/${id}`)).json(),
      ).run;
      if (!['running', 'awaiting_approval'].includes(run.status)) return run;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not end');
  }

  it('lists workflows; a new version runs only after approval, then without asking again', async () => {
    await setup();
    const { workflows, unavailable } = await list();
    expect(unavailable).toEqual([]);
    expect(workflows.map((w) => [w.file, w.language, w.approved, w.description])).toEqual([
      ['fail.mjs', 'javascript', false, 'Always fails.'],
      ['slow.mjs', 'javascript', false, 'Waits.'],
      ['sum.mjs', 'javascript', false, 'Adds the numbers it is given.'],
    ]);
    const source = workflowSourceResponseSchema.parse(
      (await call('GET', `/api/v1/resources/${repositoryId}/workflows/sum.mjs`)).json(),
    );
    expect(source.content).toBe(SUM);
    expect(source.workflow.hash).toBe(sha(SUM));

    // First run: the version waits for approval, with its code shown and a high risk.
    const res = await start('sum.mjs', sha(SUM), { numbers: [1, 2, 3] });
    expect(res.statusCode, res.body).toBe(201);
    const waiting = res.json<{ run: WorkflowRun }>().run;
    expect(waiting).toMatchObject({ status: 'awaiting_approval', trigger: 'manual' });
    const approval = (await call('GET', `/api/v1/approvals/${waiting.approvalId}`)).json<{
      approval: Approval;
    }>().approval;
    expect(approval).toMatchObject({ kind: 'workflow.approve', status: 'pending' });
    expect(approval.params.content).toBe(SUM);
    expect(approval.risk).toMatchObject({ level: 'high', reasons: [{ code: 'new_code' }] });
    expect((await call('POST', `/api/v1/approvals/${approval.id}/approve`)).statusCode).toBe(409);
    const ok = await call('POST', `/api/v1/approvals/${approval.id}/approve`, {
      acknowledged: true,
    });
    expect(ok.statusCode, ok.body).toBe(200);

    const done = await settled(waiting.id);
    expect(done).toMatchObject({
      status: 'succeeded',
      exitCode: 0,
      result: { total: 6 },
      input: { numbers: [1, 2, 3] },
      error: null,
    });
    expect(done.output).toContain('adding 3 numbers');
    expect(done.durationMs).toBeGreaterThanOrEqual(0);

    // The same version now runs at once.
    const again = (await start('sum.mjs', sha(SUM), { numbers: [10] })).json<{
      run: WorkflowRun;
    }>().run;
    expect(again).toMatchObject({ status: 'running', approvalId: null });
    expect((await settled(again.id)).result).toEqual({ total: 10 });
    const listed = (await list()).workflows.find((w) => w.file === 'sum.mjs');
    expect(listed).toMatchObject({
      approved: true,
      lastRun: { id: again.id, status: 'succeeded' },
    });

    // A changed file is a new version: approval again; the old hash is refused as stale.
    const changed = SUM.replace('Adds', 'Sums');
    await writeFile(path.join(repo, 'workflows', 'sum.mjs'), changed);
    const stale = await start('sum.mjs', sha(SUM), { numbers: [1] });
    expect(stale.json<{ error: { code: string } }>().error.code).toBe('stale');
    const fresh = (await start('sum.mjs', sha(changed), { numbers: [1] })).json<{
      run: WorkflowRun;
    }>().run;
    expect(fresh.status).toBe('awaiting_approval');

    const audit = (await call('GET', '/api/v1/audit-events?category=workflow&limit=50')).json<{
      events: { action: string }[];
    }>().events;
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['workflow.run_start', 'workflow.run_finish']),
    );
  });

  it('a rejected version never runs; failures and stops are reported as they happened', async () => {
    await setup();
    const waiting = (await start('fail.mjs', sha(FAIL))).json<{ run: WorkflowRun }>().run;
    await call('POST', `/api/v1/approvals/${waiting.approvalId}/reject`);
    const rejected = await settled(waiting.id);
    expect(rejected).toMatchObject({ status: 'canceled', output: null });
    expect(rejected.error).toContain('not approved');

    const approveAndRun = async (file: string, content: string, extra: object = {}) => {
      const run = (await start(file, sha(content), undefined, extra)).json<{ run: WorkflowRun }>()
        .run;
      if (run.approvalId) {
        await call('POST', `/api/v1/approvals/${run.approvalId}/approve`, { acknowledged: true });
      }
      return run;
    };
    const failing = await settled((await approveAndRun('fail.mjs', FAIL)).id);
    expect(failing).toMatchObject({ status: 'failed', exitCode: 3, error: 'Exited with code 3.' });
    expect(failing.output).toContain('boom');

    const timedOut = await settled((await approveAndRun('slow.mjs', SLOW, { timeoutSec: 1 })).id);
    expect(timedOut.status).toBe('failed');
    expect(timedOut.error).toContain('time limit');

    const slow = (await start('slow.mjs', sha(SLOW))).json<{ run: WorkflowRun }>().run;
    expect(slow.status).toBe('running');
    await new Promise((r) => setTimeout(r, 300));
    const canceled = await call('POST', `/api/v1/workflow-runs/${slow.id}/cancel`);
    expect(canceled.statusCode, canceled.body).toBe(200);
    expect((await settled(slow.id)).status).toBe('canceled');
  });

  it('nothing is offered or run where workflows are off on the computer', async () => {
    await setup(false);
    expect(await list()).toEqual({
      workflows: [],
      repositories: [],
      unavailable: [{ repositoryId, repositoryLabel: 'App repo', reason: 'disabled' }],
    });
    const res = await start('sum.mjs', sha(SUM));
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('not_allowed');
  });

  it('marks runs interrupted by a restart', async () => {
    await setup();
    const run = (await start('slow.mjs', sha(SLOW))).json<{ run: WorkflowRun }>().run;
    await call('POST', `/api/v1/approvals/${run.approvalId}/approve`, { acknowledged: true });
    for (let i = 0; i < 100; i++) {
      const r = (await call('GET', `/api/v1/workflow-runs/${run.id}`)).json<{ run: WorkflowRun }>()
        .run;
      if (r.status === 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await recoverInterruptedWorkflowRuns(database.db)).toBe(1);
    await call('POST', `/api/v1/workflow-runs/${run.id}/cancel`).catch(() => undefined);
    const after = (await call('GET', `/api/v1/workflow-runs/${run.id}`)).json<{
      run: WorkflowRun;
    }>().run;
    expect(after.status).toBe('interrupted');
  });

  // ── Triggers, retries and resume (M17) ─────────────────────────────────────────────────────
  async function approved(file: string, content: string) {
    const run = (await start(file, sha(content), { numbers: [] }, { timeoutSec: 1 })).json<{
      run: WorkflowRun;
    }>().run;
    if (run.approvalId) {
      await call('POST', `/api/v1/approvals/${run.approvalId}/approve`, { acknowledged: true });
    }
    await settled(run.id);
  }
  const addTrigger = (body: object) =>
    call('POST', `/api/v1/resources/${repositoryId}/workflows/triggers`, body);
  const runsOf = async (file: string) =>
    (await call('GET', `/api/v1/workflow-runs?repositoryId=${repositoryId}&file=${file}`)).json<{
      runs: WorkflowRun[];
    }>().runs;

  it('a schedule starts its workflow when due, once, and not while its last run waits', async () => {
    await setup();
    const res = await addTrigger({
      kind: 'schedule',
      file: 'sum.mjs',
      cron: '*/5 * * * *',
      input: { numbers: [2, 3] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const trigger = res.json<{ trigger: WorkflowTrigger }>().trigger;
    expect(trigger).toMatchObject({ kind: 'schedule', enabled: true, webhookPath: null });
    const due = new Date(trigger.nextRunAt!);
    expect(due.getMinutes() % 5).toBe(0);

    // Not approved yet: the scheduled run waits, and the next time does not pile up a second.
    await services.workflows.tick(due);
    await services.workflows.tick(due);
    await services.workflows.tick(new Date(due.getTime() + 5 * 60_000));
    const waiting = await runsOf('sum.mjs');
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({
      trigger: 'schedule',
      triggerId: trigger.id,
      status: 'awaiting_approval',
    });
    // A manual run of the same version shares the open approval instead of asking twice.
    const manual = (await start('sum.mjs', sha(SUM), { numbers: [1] })).json<{ run: WorkflowRun }>()
      .run;
    expect(manual.approvalId).toBe(waiting[0]?.approvalId);
    await call('POST', `/api/v1/approvals/${manual.approvalId}/approve`, { acknowledged: true });
    expect(await settled(waiting[0]!.id)).toMatchObject({
      status: 'succeeded',
      result: { total: 5 },
    });

    const later = new Date(due.getTime() + 10 * 60_000);
    await services.workflows.tick(later);
    const runs = await runsOf('sum.mjs');
    expect(runs).toHaveLength(3);
    expect((await settled(runs[0]!.id)).result).toEqual({ total: 5 });
    const [after] = (await call('GET', '/api/v1/workflow-triggers')).json<{
      triggers: WorkflowTrigger[];
    }>().triggers;
    expect(new Date(after!.nextRunAt!).getTime()).toBe(later.getTime() + 5 * 60_000);

    // Switched off, it has no next time; deleted, it is gone.
    const off = await call('PATCH', `/api/v1/workflow-triggers/${trigger.id}`, { enabled: false });
    expect(off.json<{ trigger: WorkflowTrigger }>().trigger).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
    expect((await call('DELETE', `/api/v1/workflow-triggers/${trigger.id}`)).statusCode).toBe(204);
    expect(
      (await addTrigger({ kind: 'schedule', file: 'sum.mjs', cron: 'every day' })).statusCode,
    ).toBe(400);
  });

  it('failed runs are retried with a growing delay until attempts run out', async () => {
    await setup();
    await approved('fail.mjs', FAIL);
    const trigger = (
      await addTrigger({
        kind: 'schedule',
        file: 'fail.mjs',
        cron: '0 0 1 1 *',
        maxAttempts: 3,
        retryDelaySec: 10,
      })
    ).json<{ trigger: WorkflowTrigger }>().trigger;
    await services.workflows.tick(new Date(trigger.nextRunAt!));
    const first = await settled((await runsOf('fail.mjs'))[0]!.id);
    expect(first).toMatchObject({ status: 'failed', attempt: 1, maxAttempts: 3 });
    const wait1 = new Date(first.nextRetryAt!).getTime() - Date.now();
    expect(wait1).toBeGreaterThan(5_000);
    expect(wait1).toBeLessThanOrEqual(10_000);

    await services.workflows.tick(new Date(Date.now() + 11_000));
    const second = await settled((await runsOf('fail.mjs'))[0]!.id);
    expect(second).toMatchObject({ trigger: 'retry', attempt: 2, retryOf: first.id });
    expect(new Date(second.nextRetryAt!).getTime() - Date.now()).toBeGreaterThan(15_000);

    await services.workflows.tick(new Date(Date.now() + 21_000));
    const third = await settled((await runsOf('fail.mjs'))[0]!.id);
    expect(third).toMatchObject({ attempt: 3, status: 'failed', nextRetryAt: null });
    expect(await runsOf('fail.mjs')).toHaveLength(4);

    // Run again by hand: a fresh run of the same workflow with the same input.
    const again = await call('POST', `/api/v1/workflow-runs/${third.id}/again`);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json<{ run: WorkflowRun }>().run).toMatchObject({
      trigger: 'retry',
      retryOf: third.id,
      attempt: 1,
    });
  });

  it('a webhook starts its workflow only with its token', async () => {
    await setup();
    await approved('sum.mjs', SUM);
    const created = (await addTrigger({ kind: 'webhook', file: 'sum.mjs' })).json<{
      trigger: WorkflowTrigger;
      token: string;
    }>();
    expect(created.token.length).toBeGreaterThan(30);
    const url = created.trigger.webhookPath!;
    expect(url).toBe(`/api/v1/hooks/workflows/${created.trigger.id}`);
    // The token is shown once: listing never returns it.
    expect((await call('GET', '/api/v1/workflow-triggers')).body).not.toContain(created.token);

    const hook = (authorization?: string, payload: object = { numbers: [4, 5] }) =>
      app.inject({
        method: 'POST',
        url,
        headers: authorization ? { authorization } : {},
        payload,
      });
    expect((await hook()).statusCode).toBe(404);
    expect((await hook('Bearer wrong')).statusCode).toBe(404);
    const ok = await hook(`Bearer ${created.token}`);
    expect(ok.statusCode, ok.body).toBe(202);
    const run = await settled(ok.json<{ runId: string }>().runId);
    expect(run).toMatchObject({ trigger: 'webhook', status: 'succeeded', result: { total: 9 } });

    await call('PATCH', `/api/v1/workflow-triggers/${created.trigger.id}`, { enabled: false });
    expect((await hook(`Bearer ${created.token}`)).statusCode).toBe(404);
  });

  it('runs interrupted by a restart resume when they have attempts left', async () => {
    await setup();
    await writeFile(path.join(repo, 'workflows', 'slow.mjs'), SLOW);
    const trigger = (
      await addTrigger({
        kind: 'schedule',
        file: 'slow.mjs',
        cron: '0 0 1 1 *',
        maxAttempts: 2,
        retryDelaySec: 10,
        timeoutSec: 3,
      })
    ).json<{ trigger: WorkflowTrigger }>().trigger;
    await approved('slow.mjs', SLOW);
    await services.workflows.tick(new Date(trigger.nextRunAt!));
    const [run] = await runsOf('slow.mjs');
    expect(run).toMatchObject({ trigger: 'schedule', status: 'running' });
    expect(await recoverInterruptedWorkflowRuns(database.db)).toBe(1);
    const interrupted = (await call('GET', `/api/v1/workflow-runs/${run!.id}`)).json<{
      run: WorkflowRun;
    }>().run;
    expect(interrupted.status).toBe('interrupted');
    expect(interrupted.nextRetryAt).not.toBeNull();
    await services.workflows.tick(new Date(Date.now() + 11_000));
    const [resumed] = await runsOf('slow.mjs');
    expect(resumed).toMatchObject({ trigger: 'retry', attempt: 2, retryOf: run!.id });
    await settled(resumed!.id);
  }, 20_000);

  // ── Studio (M18) ───────────────────────────────────────────────────────────────────────────
  it('the Studio saves code to the computer; a saved version still needs approval to run', async () => {
    await setup();
    const save = (file: string, content: string, baseHash: string | null) =>
      call('PUT', `/api/v1/resources/${repositoryId}/workflows/${file}`, { content, baseHash });
    const source = async (file: string) =>
      workflowSourceResponseSchema.parse(
        (await call('GET', `/api/v1/resources/${repositoryId}/workflows/${file}`)).json(),
      );
    const V1 = '// Greets.\nconsole.log("::result::1");\n';
    const created = await save('greet.mjs', V1, null);
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json<{ workflow: { hash: string } }>().workflow.hash).toBe(sha(V1));
    expect((await save('greet.mjs', V1, null)).statusCode).toBe(409);
    expect((await save('greet.mjs', 'x', sha('other'))).statusCode).toBe(409);
    expect((await save('../greet.mjs', V1, null)).statusCode).toBe(404);

    let s = await source('greet.mjs');
    expect(s).toMatchObject({ content: V1, approvedContent: null, devCostUsd: 0 });
    expect(s.workflow.approved).toBe(false);
    const run = (await start('greet.mjs', sha(V1))).json<{ run: WorkflowRun }>().run;
    expect(run.status).toBe('awaiting_approval');
    await call('POST', `/api/v1/approvals/${run.approvalId}/approve`, { acknowledged: true });
    expect((await settled(run.id)).result).toBe(1);

    // An edit is saved from the approved version; it is compared with it and needs approval.
    const V2 = V1.replace('1', '2');
    expect((await save('greet.mjs', V2, sha(V1))).statusCode).toBe(200);
    s = await source('greet.mjs');
    expect(s).toMatchObject({ content: V2, approvedContent: V1 });
    expect(s.workflow.approved).toBe(false);
    const audit = (await call('GET', '/api/v1/audit-events?category=workflow&limit=50')).json<{
      events: { action: string }[];
    }>().events;
    expect(audit.filter((e) => e.action === 'workflow.save')).toHaveLength(2);
  });

  it('drafting with AI returns code without saving or running it, and counts its cost', async () => {
    await setup();
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    const res = await call('POST', `/api/v1/resources/${repositoryId}/workflows/drafts`, {
      file: 'hi.mjs',
      instructions: 'Print a greeting',
    });
    expect(res.statusCode, res.body).toBe(200);
    const { draft } = res.json<{ draft: { code: string; summary: string; costUsd: number } }>();
    expect(draft.code).toContain('::result::');
    expect(draft.summary).toBe('Prints a greeting as its result.');
    // Nothing was written: the file does not exist yet.
    expect(
      (await call('GET', `/api/v1/resources/${repositoryId}/workflows/hi.mjs`)).statusCode,
    ).toBe(404);
    const saved = await call('PUT', `/api/v1/resources/${repositoryId}/workflows/hi.mjs`, {
      content: draft.code,
      baseHash: null,
    });
    expect(saved.statusCode).toBe(200);
    const s = workflowSourceResponseSchema.parse(
      (await call('GET', `/api/v1/resources/${repositoryId}/workflows/hi.mjs`)).json(),
    );
    expect(s.devCostUsd).toBeCloseTo(draft.costUsd, 6);
    expect(draft.costUsd).toBeGreaterThan(0);
    // The model saw what to write and the rules for results.
    const body = JSON.stringify(mock.requests.at(-1));
    expect(body).toContain('Print a greeting');
    expect(body).toContain('ACC_WORKFLOW_INPUT');
  });

  // ── Library (M19) ──────────────────────────────────────────────────────────────────────────
  it('exports without private data, imports as unapproved code with schedules off, keeps versions', async () => {
    await setup();
    await approved('sum.mjs', SUM);
    await addTrigger({
      kind: 'schedule',
      file: 'sum.mjs',
      cron: '0 7 * * *',
      input: { numbers: [42], secret: 'private' },
    });
    await addTrigger({ kind: 'webhook', file: 'sum.mjs' });
    const exported = await call(
      'GET',
      `/api/v1/resources/${repositoryId}/workflows/sum.mjs/export`,
    );
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.headers['content-disposition']).toContain('sum.workflow.json');
    const pkg = exported.json<WorkflowPackage>();
    expect(pkg).toMatchObject({ format: 'acc-workflow/1', file: 'sum.mjs', content: SUM });
    expect(pkg.triggers).toHaveLength(2);
    expect(exported.body).not.toContain('private');
    expect(exported.body).not.toContain('token');

    const imported = await call('POST', `/api/v1/resources/${repositoryId}/workflows/import`, {
      package: pkg,
      file: 'sum-copy.mjs',
    });
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json()).toMatchObject({ file: 'sum-copy.mjs', triggers: 1, inspection: [] });
    const copy = (await list()).workflows.find((w) => w.file === 'sum-copy.mjs');
    expect(copy).toMatchObject({ approved: false }); // imported code is never approved
    const triggers = (
      await call('GET', `/api/v1/workflow-triggers?repositoryId=${repositoryId}&file=sum-copy.mjs`)
    ).json<{ triggers: WorkflowTrigger[] }>().triggers;
    expect(triggers).toMatchObject([{ kind: 'schedule', enabled: false, input: null }]);

    // Not over an existing file, not with damaged code, not under another language's name.
    const again = (body: object) =>
      call('POST', `/api/v1/resources/${repositoryId}/workflows/import`, body);
    expect((await again({ package: pkg })).statusCode).toBe(409);
    expect(
      (await again({ package: { ...pkg, content: `${SUM}//x` }, file: 'x.mjs' })).statusCode,
    ).toBe(400);
    expect((await again({ package: pkg, file: 'x.py' })).statusCode).toBe(400);

    const versions = (
      await call('GET', `/api/v1/resources/${repositoryId}/workflows/sum.mjs/versions`)
    ).json<{ versions: { hash: string; content: string | null }[] }>().versions;
    expect(versions).toEqual([expect.objectContaining({ hash: sha(SUM), content: SUM })]);
  });

  it('what the inspection finds raises the approval risk', async () => {
    await setup();
    const RISKY = '// Risky.\nconst c = require("node:child_process");\neval(atob("MQ=="));\n';
    await writeFile(path.join(repo, 'workflows', 'risky.cjs'), RISKY);
    const run = (await start('risky.cjs', sha(RISKY))).json<{ run: WorkflowRun }>().run;
    const approval = (await call('GET', `/api/v1/approvals/${run.approvalId}`)).json<{
      approval: Approval;
    }>().approval;
    expect(approval.risk.level).toBe('critical');
    expect(approval.risk.reasons.map((r) => [r.code, r.detail])).toEqual([
      ['new_code', null],
      ['sensitive_code', 'runs_programs'],
      ['suspicious_code', 'dynamic_code, hidden_code'],
    ]);
    // Critical: an acknowledgement is not enough; the repository's name must be typed.
    expect(
      (await call('POST', `/api/v1/approvals/${run.approvalId}/approve`, { acknowledged: true }))
        .statusCode,
    ).toBe(409);
  });
});
