import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import { type AgentRun, runDetailResponseSchema, type SelfStatus } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 9 · M53: the owner asks for a change to the Command Center itself. The Developer makes
 * it in a worktree and runs the owner's check; a small change with a green check merges by the
 * owner's rule, anything else waits. Real local agent, real Git, mock Claude.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let repo: string;
let script: (results: string[]) => MockTurn;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const resultsOf = (body: MockRequestBody) =>
  body.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content.filter((b) => b.type === 'tool_result').map((b) => String(b.content))
      : [],
  );

/** Writes each file in turn, then (or in between) runs the check, then answers. */
const steps =
  (...turns: ({ write: [string, string] } | 'check')[]) =>
  (r: string[]): MockTurn => {
    const t = turns[r.length];
    if (!t) return { text: 'Changed it; the check passed.' };
    return t === 'check'
      ? { toolUses: [{ name: 'run_check', input: { name: 'check' } }] }
      : { toolUses: [{ name: 'write_file', input: { path: t.write[0], content: t.write[1] } }] };
  };

describe.skipIf(!TEST_DATABASE_URL)('changing the Command Center itself (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-self-'));
    repo = path.join(base, 'cc');
    await mkdir(repo);
    git(base, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.name', 'Test Owner');
    git(repo, 'config', 'user.email', 'owner@example.test');
    git(repo, 'config', 'commit.gpgsign', 'false');
    git(repo, 'config', 'core.autocrlf', 'false');
    await writeFile(path.join(repo, 'README.md'), '# Command Center\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'First commit');

    await database.reset();
    script = () => ({ text: 'Done.' });
    mock = await startMockAnthropic({ turn: (body) => script(resultsOf(body)) });
    app = await buildTestApp(
      database.db,
      {},
      { adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })] },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await mock.close();
    await rm(base, { recursive: true, force: true });
  });

  function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
    return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  }

  /** Pairs the agent with the repository and a check, links it, and chooses it. */
  async function setup(autoMerge = true) {
    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Dev PC', platform: 'linux' },
      })
    ).json<{ device: { id: string }; token: string }>();
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [{ name: 'cc', path: repo, gitWrite: true }],
        exclude: [],
        workspacesDir: path.join(base, 'agent-data', 'worktrees'),
        tasks: [
          {
            name: 'check',
            root: 'cc',
            cwd: '',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
            timeoutSec: 30,
          },
        ],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    const projectId = (await call('POST', '/api/v1/projects', { name: 'Command Center' })).json<{
      project: { id: string };
    }>().project.id;
    const repositoryId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'repository',
        deviceId: paired.device.id,
        root: 'cc',
        label: 'CC code',
      })
    ).json<{ resource: { id: string } }>().resource.id;
    const res = await call('PUT', '/api/v1/self', { repositoryId, check: 'check', autoMerge });
    expect(res.statusCode, res.body).toBe(200);
    return { repositoryId, status: res.json<SelfStatus>() };
  }

  async function settled(runId: string) {
    for (let i = 0; i < 400; i++) {
      const { run } = runDetailResponseSchema.parse(
        (await call('GET', `/api/v1/runs/${runId}`)).json(),
      );
      const ws = run.workspace;
      const done =
        run.status !== 'running' &&
        ws?.state !== 'active' &&
        (ws?.state !== 'review' || (run.selfChange?.decision && ws.approvalStatus !== 'running'));
      if (done) return run;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not settle');
  }

  const ask = async (request: string) => {
    const res = await call('POST', '/api/v1/self/changes', { request, title: 'Greeting' });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ run: AgentRun }>().run;
  };

  const audit = () =>
    database.sql<{ action: string; actor_type: string; metadata: Record<string, unknown> }[]>`
      select action, actor_type, metadata from audit_events
      where action like 'self.%' or action = 'approval.approve' order by created_at`;

  it('needs a repository and a check first, and says what is missing', async () => {
    const before = (await call('GET', '/api/v1/self')).json<SelfStatus>();
    expect(before).toMatchObject({ ready: false, repository: null, config: { autoMerge: true } });
    expect(before.reason).toContain('Choose the repository');
    const refused = await call('POST', '/api/v1/self/changes', { request: 'x' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: { code: string } }>().error.code).toBe('self_not_ready');

    const { status } = await setup();
    expect(status).toMatchObject({
      ready: true,
      reason: null,
      checks: ['check'],
      repository: { label: 'CC code', projectName: 'Command Center', online: true },
    });
  });

  it('merges a small change with a green check by the owner’s rule', async () => {
    await setup();
    script = steps({ write: ['docs/greeting.md', 'Hello from Jarvis.\n'] }, 'check');
    const started = await ask('Add a greeting page');
    expect(started.selfChange).toEqual({ decision: null });
    expect(started.task).toContain('Add a greeting page');
    expect(started.task).toContain('Run the check "check"');

    const run = await settled(started.id);
    expect(run.selfChange).toEqual({ decision: { auto: true, reasons: [] } });
    expect(run.workspace?.approvalStatus).toBe('succeeded');
    expect((await readFile(path.join(repo, 'docs/greeting.md'), 'utf8')).trim()).toBe(
      'Hello from Jarvis.',
    );
    const events = await audit();
    expect(events.map((e) => e.action)).toEqual([
      'self.configure',
      'self.change',
      'self.auto_merge',
      'approval.approve',
    ]);
    expect(events[3]?.actor_type).toBe('system');
    expect(String(events[3]?.metadata.rule)).toContain('owner rule');
  });

  it('leaves a change that touches a sensitive part, or was not re-checked, for the owner', async () => {
    await setup();
    script = steps({ write: ['packages/db/src/extra.ts', 'export const x = 1;\n'] }, 'check');
    const sensitive = await settled((await ask('Add a table')).id);
    expect(sensitive.selfChange?.decision).toEqual({ auto: false, reasons: ['sensitive_file'] });
    expect(sensitive.workspace?.approvalStatus).toBe('pending');

    script = steps({ write: ['docs/a.md', 'A\n'] }, 'check', { write: ['docs/b.md', 'B\n'] });
    const stale = await settled((await ask('Two pages')).id);
    expect(stale.selfChange?.decision).toEqual({ auto: false, reasons: ['check_stale'] });
    expect(stale.workspace?.approvalStatus).toBe('pending');
    expect(git(repo, 'log', '--oneline').split('\n')).toHaveLength(1);
    expect((await audit()).filter((e) => e.action === 'self.review_needed')).toHaveLength(2);
  });

  it('waits for the owner when merging by itself is off', async () => {
    await setup(false);
    script = steps({ write: ['docs/c.md', 'C\n'] }, 'check');
    const run = await settled((await ask('One page')).id);
    expect(run.selfChange?.decision).toEqual({ auto: false, reasons: ['auto_merge_off'] });
    expect(run.workspace?.approvalStatus).toBe('pending');
  });
});
