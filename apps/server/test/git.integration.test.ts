import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import type { Approval, GitDiff, GitLog, GitStatus, RepositoryTasks } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Response bodies used below; which fields exist depends on the endpoint. */
interface Body {
  error: { code: string; message: string };
  project: { id: string };
  resource: { id: string; kind: string };
  status: GitStatus;
  diff: GitDiff;
  approval: Approval;
  approvals: Approval[];
}

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let base: string;
let repo: string;
let plain: string;
let agent: RunningAgent | undefined;
let deviceId: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe.skipIf(!TEST_DATABASE_URL)('Git and local tasks through approvals', () => {
  beforeAll(async () => {
    await database.setup();
  });
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-git-'));
    repo = path.join(base, 'app');
    plain = path.join(base, 'plain');
    await mkdir(repo);
    await mkdir(plain);
    git(base, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.name', 'Test Owner');
    git(repo, 'config', 'user.email', 'owner@example.test');
    git(repo, 'config', 'commit.gpgsign', 'false');
    await writeFile(path.join(repo, 'README.md'), '# App\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'First commit');

    await database.reset();
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await rm(base, { recursive: true, force: true });
  });

  /** Pairs and starts a real agent: "app" allows Git writes unless told otherwise. */
  async function connect(gitWrite = true) {
    const code = (
      await app.inject({ method: 'POST', url: '/api/v1/devices/pairing-codes', headers: auth })
    ).json<{ code: string }>().code;
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Laptop', platform: 'linux' },
      })
    ).json<{ device: { id: string }; token: string }>();
    deviceId = paired.device.id;
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [
          { name: 'app', path: repo, ...(gitWrite ? { gitWrite } : {}) },
          { name: 'plain', path: plain },
        ],
        exclude: [],
        tasks: [
          {
            name: 'check',
            root: 'app',
            cwd: '',
            command: process.execPath,
            args: ['-e', 'console.log("all good")'],
            timeoutSec: 30,
          },
          {
            name: 'fail',
            root: 'app',
            cwd: '',
            command: process.execPath,
            args: ['-e', 'console.error("broken"); process.exit(2)'],
            timeoutSec: 30,
          },
          {
            name: 'other',
            root: 'plain',
            cwd: '',
            command: process.execPath,
            args: ['-e', '0'],
            timeoutSec: 30,
          },
        ],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
  }

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers: auth, ...(payload && { payload }) });

  async function linkRepo(root = 'app') {
    const projectId = (await call('POST', '/api/v1/projects', { name: 'App' })).json<Body>().project
      .id;
    const res = await call('POST', `/api/v1/projects/${projectId}/resources`, {
      kind: 'repository',
      deviceId,
      root,
      label: 'App repo',
    });
    return res;
  }

  async function repoId() {
    const res = await linkRepo();
    expect(res.statusCode).toBe(201);
    return res.json<Body>().resource.id;
  }

  const status = async (id: string) =>
    (await call('GET', `/api/v1/resources/${id}/git/status`)).json<Body>().status;

  async function waitFor(id: string, done: (a: Approval) => boolean) {
    for (let i = 0; i < 100; i++) {
      const a = (await call('GET', `/api/v1/approvals/${id}`)).json<Body>().approval;
      if (done(a)) return a;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('approval did not finish');
  }

  async function auditActions() {
    const rows = await database.sql<
      { action: string }[]
    >`select action from audit_events where action ~ '^(git|task|approval)\\.' order by created_at, action`;
    return rows.map((r) => r.action);
  }

  it('links only real repositories, and never indexes them', async () => {
    await connect();
    const notRepo = await linkRepo('plain');
    expect(notRepo.json<Body>().error.code).toBe('not_a_repository');
    const id = await repoId();
    const sync = await call('POST', `/api/v1/resources/${id}/sync`);
    expect(sync.json<Body>().error.code).toBe('not_indexed');
  });

  it('shows status, history and diffs through the agent, and audits the reads', async () => {
    await connect();
    const id = await repoId();
    await writeFile(path.join(repo, 'README.md'), '# App\n\nMore.\n');
    await writeFile(path.join(repo, '.env'), 'SECRET=1\n');
    const s = await status(id);
    expect(s).toMatchObject({ name: 'app', branch: 'main', writable: true });
    expect(s.files.map((f) => f.path)).toEqual(['README.md']);

    const log = (await call('GET', `/api/v1/resources/${id}/git/log`)).json<GitLog>();
    expect(log.commits.map((c) => c.subject)).toEqual(['First commit']);
    const diff = (await call('GET', `/api/v1/resources/${id}/git/diff?file=README.md`)).json<Body>()
      .diff;
    expect(diff.patch).toContain('+More.');
    const env = await call('GET', `/api/v1/resources/${id}/git/diff?file=.env`);
    expect(env.json<Body>().error.code).toBe('excluded');
    const commit = await call(
      'GET',
      `/api/v1/resources/${id}/git/commits/${log.commits[0]?.id ?? ''}`,
    );
    expect(commit.json<{ commit: { files: unknown[] } }>().commit.files).toHaveLength(1);
    expect(await auditActions()).toEqual(['git.read', 'git.read', 'git.read', 'git.read']);
  });

  it('commits only after approval, exactly once', async () => {
    await connect();
    const id = await repoId();
    await writeFile(path.join(repo, 'README.md'), '# App\n\nReviewed.\n');
    const s = await status(id);
    const requested = await call('POST', `/api/v1/resources/${id}/git/commit`, {
      message: 'Update the readme',
      files: [{ path: 'README.md', blob: s.files[0]?.blob }],
      expectedHead: s.head,
    });
    expect(requested.statusCode).toBe(201);
    const approval = requested.json<Body>().approval;
    expect(approval).toMatchObject({
      kind: 'git.commit',
      status: 'pending',
      resourceLabel: 'App repo',
      summary: 'Commit 1 file to main: “Update the readme”',
      params: { root: 'app', path: '', message: 'Update the readme' },
    });
    // Nothing happened on the computer yet.
    expect(git(repo, 'log', '--format=%s')).toBe('First commit');
    const pending = (await call('GET', `/api/v1/approvals?status=pending`)).json<Body>();
    expect(pending.approvals.map((a) => a.id)).toEqual([approval.id]);

    const approved = await call('POST', `/api/v1/approvals/${approval.id}/approve`);
    expect(approved.json<Body>().approval).toMatchObject({
      status: 'succeeded',
      result: { branch: 'main' },
    });
    expect(git(repo, 'log', '--format=%s')).toBe('Update the readme\nFirst commit');

    const again = await call('POST', `/api/v1/approvals/${approval.id}/approve`);
    expect(again.statusCode).toBe(409);
    expect(again.json<Body>().error.code).toBe('not_pending');
    expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('2');
    expect(await auditActions()).toEqual([
      'git.read',
      'approval.request',
      'approval.approve',
      'git.commit',
    ]);
  });

  it('records a failed operation when the repository changed after review', async () => {
    await connect();
    const id = await repoId();
    await writeFile(path.join(repo, 'README.md'), 'one\n');
    const s = await status(id);
    const approval = (
      await call('POST', `/api/v1/resources/${id}/git/commit`, {
        message: 'One',
        files: [{ path: 'README.md', blob: s.files[0]?.blob }],
        expectedHead: s.head,
      })
    ).json<Body>().approval;
    await writeFile(path.join(repo, 'README.md'), 'two\n');
    const result = (await call('POST', `/api/v1/approvals/${approval.id}/approve`)).json<Body>();
    expect(result.approval).toMatchObject({
      status: 'failed',
      error: 'README.md changed since you reviewed it',
    });
    expect(git(repo, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('can reject, and does not run expired approvals', async () => {
    await connect();
    const id = await repoId();
    const create = () =>
      call('POST', `/api/v1/resources/${id}/git/switch`, { branch: 'feature/x', create: true });
    const first = (await create()).json<Body>().approval;
    expect(first.summary).toBe('Create branch feature/x from main and switch to it');
    const rejected = (await call('POST', `/api/v1/approvals/${first.id}/reject`)).json<Body>();
    expect(rejected.approval.status).toBe('rejected');
    expect((await call('POST', `/api/v1/approvals/${first.id}/approve`)).statusCode).toBe(409);

    const second = (await create()).json<Body>().approval;
    await database.sql`update approvals set expires_at = now() - interval '1 second' where id = ${second.id}`;
    const late = await call('POST', `/api/v1/approvals/${second.id}/approve`);
    expect(late.json<Body>().error.message).toBe('This approval is expired');
    expect(git(repo, 'branch', '--show-current')).toBe('main');

    const third = (await create()).json<Body>().approval;
    await call('POST', `/api/v1/approvals/${third.id}/approve`);
    expect(git(repo, 'branch', '--show-current')).toBe('feature/x');
    const exists = await create();
    expect(exists.statusCode).toBe(409);
  });

  it('refuses to request changes where the computer does not allow them', async () => {
    await connect(false);
    const id = await repoId();
    expect((await status(id)).writable).toBe(false);
    const res = await call('POST', `/api/v1/resources/${id}/git/switch`, {
      branch: 'x',
      create: true,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<Body>().error.code).toBe('not_allowed');
    // Even an approval written straight into the database is refused by the agent itself.
    const [{ id: approvalId } = { id: '' }] = await database.sql<{ id: string }[]>`
      insert into approvals (owner_id, project_id, resource_id, device_id, kind, summary, params, expires_at)
      select owner_id, project_id, id, device_id, 'git.switch', 'forged',
             '{"root":"app","path":"","branch":"x","create":true}'::jsonb, now() + interval '1 hour'
      from project_resources where id = ${id} returning id`;
    const forged = (await call('POST', `/api/v1/approvals/${approvalId}/approve`)).json<Body>();
    expect(forged.approval.status).toBe('failed');
    expect(forged.approval.error).toMatch(/Git changes are off/);
    expect(git(repo, 'branch', '--list', 'x')).toBe('');
  });

  it('runs allowed tasks after approval and keeps their output', async () => {
    await connect();
    const id = await repoId();
    const tasks = (await call('GET', `/api/v1/resources/${id}/tasks`)).json<RepositoryTasks>();
    expect(tasks.online).toBe(true);
    // Only the tasks of this repository's folder.
    expect(tasks.tasks.map((t) => t.name)).toEqual(['check', 'fail']);
    expect(
      (await call('POST', `/api/v1/resources/${id}/tasks/other/run`)).json<Body>().error.code,
    ).toBe('unknown_task');

    const ok = (await call('POST', `/api/v1/resources/${id}/tasks/check/run`)).json<Body>()
      .approval;
    expect(ok).toMatchObject({ status: 'pending', kind: 'task.run', params: { name: 'check' } });
    const started = (await call('POST', `/api/v1/approvals/${ok.id}/approve`)).json<Body>();
    expect(['running', 'succeeded']).toContain(started.approval.status);
    const done = await waitFor(ok.id, (a) => a.status !== 'running');
    expect(done).toMatchObject({ status: 'succeeded', result: { exitCode: 0, stopped: null } });
    expect(done.result?.output).toContain('all good');

    const bad = (await call('POST', `/api/v1/resources/${id}/tasks/fail/run`)).json<Body>()
      .approval;
    await call('POST', `/api/v1/approvals/${bad.id}/approve`);
    const failed = await waitFor(bad.id, (a) => a.status !== 'running');
    expect(failed).toMatchObject({ status: 'failed', result: { exitCode: 2 } });
    expect(failed.result?.output).toContain('broken');

    const runs = (
      await call('GET', `/api/v1/approvals?resourceId=${id}&kind=task.run`)
    ).json<Body>().approvals;
    expect(runs.map((r) => r.status)).toEqual(['failed', 'succeeded']);
    expect((await auditActions()).filter((a) => a === 'task.run')).toHaveLength(2);
  });
});
