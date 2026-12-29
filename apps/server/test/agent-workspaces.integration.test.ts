import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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
import {
  type Agent,
  type AgentRun,
  type Approval,
  listAgentsResponseSchema,
  type PlanDetail,
  planDetailResponseSchema,
  type ReviewFinding,
  runDetailResponseSchema,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 3 · M13: an agent that changes code works in its own Git worktree; the owner's working
 * copy changes only when they approve the merge. Real local agent, real Git, mock Claude.
 */

const database = createTestDatabase();
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let repo: string;
let worktrees: string;
let projectId: string;
let repositoryId: string;
let script: (body: MockRequestBody, toolResults: string[]) => MockTurn;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function toolResultsOf(body: MockRequestBody): string[] {
  return body.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? m.content
          .filter((b) => b.type === 'tool_result')
          .map((b) => `${b.is_error ? 'ERROR ' : ''}${String(b.content)}`)
      : [],
  );
}

/** Writes a file, runs the check, then answers. */
const developerScript = (file: string, content: string) => (_b: MockRequestBody, r: string[]) =>
  r.length === 0
    ? { toolUses: [{ name: 'write_file', input: { path: file, content } }] }
    : r.length === 1
      ? { toolUses: [{ name: 'run_check', input: { name: 'check' } }] }
      : { text: `Added ${file}; the check passed.` };

describe.skipIf(!TEST_DATABASE_URL)('agent workspaces (integration)', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });

  async function connect(gitWrite: boolean) {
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
        roots: [{ name: 'app', path: repo, ...(gitWrite ? { gitWrite } : {}) }],
        exclude: [],
        workspacesDir: worktrees,
        tasks: [
          {
            name: 'check',
            root: 'app',
            cwd: '',
            command: process.execPath,
            args: ['-e', "console.log(require('fs').readdirSync('.').sort().join(','))"],
            timeoutSec: 30,
          },
        ],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    return paired.device.id;
  }

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-ws-'));
    repo = path.join(base, 'app');
    worktrees = path.join(base, 'agent-data', 'worktrees');
    await mkdir(repo);
    git(base, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.name', 'Test Owner');
    git(repo, 'config', 'user.email', 'owner@example.test');
    git(repo, 'config', 'commit.gpgsign', 'false');
    // The same bytes everywhere: Git for Windows may turn \n into \r\n in the working copy.
    git(repo, 'config', 'core.autocrlf', 'false');
    await writeFile(path.join(repo, 'README.md'), '# App\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'First commit');

    await database.reset();
    script = () => ({ text: 'Done.' });
    mock = await startMockAnthropic({ turn: (body) => script(body, toolResultsOf(body)) });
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

  async function setup(gitWrite = true) {
    const deviceId = await connect(gitWrite);
    projectId = (await call('POST', '/api/v1/projects', { name: 'App' })).json<{
      project: { id: string };
    }>().project.id;
    repositoryId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'repository',
        deviceId,
        root: 'app',
        label: 'App repo',
      })
    ).json<{ resource: { id: string } }>().resource.id;
  }

  function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) {
    return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
  }
  const developer = async () =>
    listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'developer') as Agent;
  const start = (agentId: string, body: object = {}) =>
    call('POST', `/api/v1/agents/${agentId}/runs`, { projectId, task: 'Add notes', ...body });
  async function finished(runId: string) {
    for (let i = 0; i < 400; i++) {
      const detail = runDetailResponseSchema.parse(
        (await call('GET', `/api/v1/runs/${runId}`)).json(),
      );
      if (detail.run.status !== 'running' && detail.run.workspace?.state !== 'active') {
        return detail;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('run did not finish');
  }

  it('changes go to a worktree, are checked there, and merge only after approval', async () => {
    await setup();
    script = developerScript('NOTES.md', 'Written by the agent.\n');
    const res = await start((await developer()).id, { repositoryId });
    expect(res.statusCode, res.body).toBe(201);
    const { run, events } = await finished(res.json<{ run: AgentRun }>().run.id);

    expect(run.status).toBe('succeeded');
    // The check ran in the worktree: it sees the new file.
    const check = events.find((e) => e.tool === 'run_check');
    expect(check?.output).toContain('Passed (exit code 0)');
    expect(check?.output).toContain('NOTES.md,README.md');
    // The owner's working copy is untouched.
    expect(existsSync(path.join(repo, 'NOTES.md'))).toBe(false);
    expect(git(repo, 'status', '--porcelain')).toBe('');

    expect(run.workspace).toMatchObject({
      repositoryId,
      repositoryLabel: 'App repo',
      state: 'review',
      approvalStatus: 'pending',
      changes: { files: [{ path: 'NOTES.md', status: 'A', additions: 1, deletions: 0 }] },
    });
    expect(run.workspace?.branch).toMatch(/^acc\//);
    expect(run.workspace?.changes?.patch).toContain('+Written by the agent.');

    // The system prompt told the model about its worktree and the available check.
    expect(JSON.stringify(mock.requests[0]?.system)).toContain(
      'Checks you can run with run_check: check.',
    );

    const approvalId = run.workspace?.approvalId ?? '';
    const pending = (await call('GET', `/api/v1/approvals/${approvalId}`)).json<{
      approval: Approval;
    }>().approval;
    expect(pending).toMatchObject({ kind: 'agent.merge', status: 'pending' });
    expect(pending.summary).toBe('Merge 1 changed file from “Developer” into main');

    const approved = await call('POST', `/api/v1/approvals/${approvalId}/approve`);
    expect(approved.json<{ approval: Approval }>().approval.status, approved.body).toBe(
      'succeeded',
    );
    expect(await readFile(path.join(repo, 'NOTES.md'), 'utf8')).toBe('Written by the agent.\n');
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('Add notes');
    expect(git(repo, 'branch', '--list', 'acc/*')).toBe('');
    expect((await finished(run.id)).run.workspace?.approvalStatus).toBe('succeeded');

    const audit = (await call('GET', '/api/v1/audit-events?limit=50')).json<{
      events: { action: string; actorType: string }[];
    }>().events;
    expect(audit.find((e) => e.action === 'approval.request')?.actorType).toBe('agent');
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining(['agent.merge', 'approval.approve']),
    );
  });

  it('in a plan, a step after a code change starts only once that change is merged', async () => {
    await setup();
    const dev = await developer();
    const reader = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'code_reader') as Agent;
    const write = developerScript('NOTES.md', 'From the plan.\n');
    script = (body, results) => {
      if (body.tools?.some((t) => t.name === 'propose_plan')) {
        return {
          toolUses: [
            {
              name: 'propose_plan',
              input: {
                summary: 'Write, then read what was merged.',
                steps: [
                  { title: 'Write notes', agent_id: dev.id, task: 'Add notes', depends_on: [] },
                  {
                    title: 'Check notes',
                    agent_id: reader.id,
                    task: 'Read notes',
                    depends_on: [1],
                  },
                ],
              },
            },
          ],
        };
      }
      return body.tools?.some((t) => t.name === 'write_file')
        ? write(body, results)
        : { text: 'The notes are there.' };
    };
    const plan = async (id: string) =>
      planDetailResponseSchema.parse((await call('GET', `/api/v1/plans/${id}`)).json());
    async function until(id: string, ok: (d: PlanDetail) => boolean) {
      for (let i = 0; i < 400; i++) {
        const d = await plan(id);
        if (ok(d)) return d;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(JSON.stringify(await plan(id)));
    }

    const res = await call('POST', '/api/v1/plans', { projectId, goal: 'Notes', repositoryId });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json<{ plan: { id: string } }>().plan.id;
    await until(id, (d) => d.plan.status === 'draft');
    await call('POST', `/api/v1/plans/${id}/approve`);

    const review = await until(id, (d) => d.steps[0]?.status === 'review');
    expect(review.steps[1]).toMatchObject({ status: 'waiting', run: null });
    expect(existsSync(path.join(repo, 'NOTES.md'))).toBe(false);

    const approvalId = review.steps[0]?.run?.workspace?.approvalId ?? '';
    await call('POST', `/api/v1/approvals/${approvalId}/approve`);
    const done = await until(id, (d) => d.plan.status !== 'running');
    expect(done.plan.status).toBe('succeeded');
    expect(done.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
    expect(await readFile(path.join(repo, 'NOTES.md'), 'utf8')).toBe('From the plan.\n');
  });

  /** The reviewer's answer when the request offers submit_review; otherwise the developer's. */
  const withReview =
    (
      verdict: 'approve' | 'request_changes' | 'reject',
      developer: (b: MockRequestBody, r: string[]) => MockTurn,
      findings: Omit<ReviewFinding, 'file'>[] = [],
    ) =>
    (body: MockRequestBody, results: string[]): MockTurn =>
      body.tools?.some((t) => t.name === 'submit_review')
        ? {
            toolUses: [
              {
                name: 'submit_review',
                input: {
                  verdict,
                  summary: `Review says ${verdict}.`,
                  requirements: [{ requirement: 'Add notes', met: 'yes' }],
                  findings,
                  risks: ['None known'],
                  limitations: [],
                },
              },
            ],
          }
        : developer(body, results);

  async function reviewed(runId: string) {
    for (let i = 0; i < 400; i++) {
      const d = runDetailResponseSchema.parse((await call('GET', `/api/v1/runs/${runId}`)).json());
      if (d.review && d.review.status !== 'running') return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('review did not finish');
  }
  const approvalOf = async (id: string) =>
    (await call('GET', `/api/v1/approvals/${id}`)).json<{ approval: Approval }>().approval;

  it('every merge gets an independent review; its report and the measured checks go with it', async () => {
    await setup();
    script = withReview('approve', developerScript('NOTES.md', 'Reviewed.\n'));
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    const { review } = await reviewed(run.id);

    expect(review).toMatchObject({
      status: 'done',
      verdict: 'approve',
      summary: 'Review says approve.',
      requirements: [{ requirement: 'Add notes', met: 'yes', note: null }],
      checks: [{ name: 'check', outcome: 'passed', stale: false }],
      risks: ['None known'],
    });
    expect(review?.model).toBeTruthy();
    // The reviewer saw the task, the diff and the measured checks, but not the author's transcript.
    const reviewRequest = mock.requests.find((r) =>
      r.tools?.some((t) => t.name === 'submit_review'),
    );
    const sent = JSON.stringify(reviewRequest?.messages);
    expect(sent).toContain('+Reviewed.');
    expect(sent).toContain('- check: passed');
    expect(sent).not.toContain('write_file');
    expect(JSON.stringify(reviewRequest?.system)).toContain('independent reviewer');

    const approval = await approvalOf(run.workspace?.approvalId ?? '');
    expect(approval.risk).toEqual({
      level: 'medium',
      reasons: [{ code: 'changes_your_branch', level: 'medium', detail: null }],
    });
    const ok = await call('POST', `/api/v1/approvals/${approval.id}/approve`);
    expect(ok.json<{ approval: Approval }>().approval.status, ok.body).toBe('succeeded');
  });

  it('a critical finding makes the merge critical: only typing the repository name approves it', async () => {
    await setup();
    script = withReview('reject', developerScript('src/auth.ts', 'export const open = true;\n'), [
      { severity: 'critical', text: 'Turns off the login check.' },
    ]);
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    await reviewed(run.id);

    const approval = await approvalOf(run.workspace?.approvalId ?? '');
    expect(approval.risk.level).toBe('critical');
    expect(approval.risk.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['security_files', 'review_critical', 'review_rejected']),
    );
    const url = `/api/v1/approvals/${approval.id}/approve`;
    const code = (r: Awaited<ReturnType<typeof call>>) =>
      r.json<{ error: { code: string } }>().error.code;
    expect(code(await call('POST', url))).toBe('confirmation_required');
    expect(code(await call('POST', url, { acknowledged: true }))).toBe('confirmation_required');
    expect(code(await call('POST', url, { confirmText: 'other' }))).toBe('confirmation_required');
    expect((await approvalOf(approval.id)).status).toBe('pending');
    expect(existsSync(path.join(repo, 'src'))).toBe(false);

    const ok = await call('POST', url, { confirmText: ' app REPO ' });
    expect(ok.json<{ approval: Approval }>().approval.status, ok.body).toBe('succeeded');
  });

  it('high risk needs an acknowledgement; a check before the last edit does not count', async () => {
    await setup();
    // Write, check, then write again: the check did not test the final version.
    const developer2 = (_b: MockRequestBody, r: string[]): MockTurn =>
      r.length === 0
        ? { toolUses: [{ name: 'write_file', input: { path: 'a.md', content: 'a\n' } }] }
        : r.length === 1
          ? { toolUses: [{ name: 'run_check', input: { name: 'check' } }] }
          : r.length === 2
            ? { toolUses: [{ name: 'write_file', input: { path: 'b.md', content: 'b\n' } }] }
            : { text: 'Done.' };
    script = withReview('request_changes', developer2);
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    const { review } = await reviewed(run.id);
    expect(review?.checks).toEqual([{ name: 'check', outcome: 'passed', stale: true }]);

    const approval = await approvalOf(run.workspace?.approvalId ?? '');
    expect(approval.risk.level).toBe('high');
    expect(approval.risk.reasons.map((r) => r.code)).toEqual([
      'changes_your_branch',
      'no_checks',
      'review_changes_requested',
    ]);
    const url = `/api/v1/approvals/${approval.id}/approve`;
    expect((await call('POST', url)).statusCode).toBe(409);
    const ok = await call('POST', url, { acknowledged: true });
    expect(ok.json<{ approval: Approval }>().approval.status, ok.body).toBe('succeeded');
  });

  it('a reviewer that hands in nothing usable leaves the review failed and the risk honest', async () => {
    await setup();
    script = (body, results) =>
      body.tools?.some((t) => t.name === 'submit_review')
        ? { text: 'Looks fine to me.' }
        : developerScript('.github/workflows/ci.yml', 'on: push\n')(body, results);
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    const { review } = await reviewed(run.id);
    expect(review).toMatchObject({ status: 'failed', verdict: null });
    expect(review?.error).toContain('did not hand in a usable review');

    const approval = await approvalOf(run.workspace?.approvalId ?? '');
    expect(approval.risk.level).toBe('critical');
    expect(approval.risk.reasons).toEqual(
      expect.arrayContaining([
        { code: 'automation_files', level: 'critical', detail: '.github/workflows/ci.yml' },
        { code: 'review_pending', level: 'medium', detail: 'failed' },
      ]),
    );

    // The owner can ask for a new review.
    script = withReview('approve', developerScript('x', 'x'));
    const again = await call('POST', `/api/v1/runs/${run.id}/review`);
    expect(again.statusCode, again.body).toBe(201);
    expect((await reviewed(run.id)).review?.verdict).toBe('approve');
  });

  it('a rejected merge removes the worktree and changes nothing', async () => {
    await setup();
    script = developerScript('src/feature.ts', 'export const x = 1;\n');
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    expect(existsSync(path.join(worktrees, run.id))).toBe(true);

    await call('POST', `/api/v1/approvals/${run.workspace?.approvalId}/reject`);
    expect(existsSync(path.join(worktrees, run.id))).toBe(false);
    expect(existsSync(path.join(repo, 'src'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'acc/*')).toBe('');
    expect((await finished(run.id)).run.workspace?.approvalStatus).toBe('rejected');
  });

  it('a run without changes leaves nothing behind', async () => {
    await setup();
    script = () => ({ text: 'Nothing needed changing.' });
    const res = await start((await developer()).id, { repositoryId });
    const { run } = await finished(res.json<{ run: AgentRun }>().run.id);
    expect(run.workspace).toMatchObject({ state: 'empty', approvalId: null });
    expect(existsSync(path.join(worktrees, run.id))).toBe(false);
  });

  it('needs a repository of the project, with Git writes allowed on the computer', async () => {
    await setup(false);
    const dev = await developer();
    const missing = await start(dev.id);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('repository_required');
    const off = await start(dev.id, { repositoryId });
    expect(off.statusCode).toBe(403);
    expect(off.json<{ error: { code: string } }>().error.code).toBe('not_allowed');
    expect((await call('GET', '/api/v1/runs')).json<{ runs: AgentRun[] }>().runs).toHaveLength(0);
  });

  it('read-only agents cannot use write tools, even if the model asks', async () => {
    await setup();
    script = (_b, r) =>
      r.length === 0
        ? { toolUses: [{ name: 'write_file', input: { path: 'x.txt', content: 'x' } }] }
        : { text: 'ok' };
    const researcher = listAgentsResponseSchema
      .parse((await call('GET', '/api/v1/agents')).json())
      .agents.find((a) => a.builtin === 'researcher') as Agent;
    const res = await start(researcher.id);
    const { run, events } = await finished(res.json<{ run: AgentRun }>().run.id);
    expect(run.workspace).toBeNull();
    expect(events.find((e) => e.tool === 'write_file')).toMatchObject({
      isError: true,
      output: 'The tool "write_file" is not available to this agent.',
    });
  });
});
