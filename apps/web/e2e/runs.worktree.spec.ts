import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Agent changes acceptance (Phase 3 · M13): the Developer agent changes a repository in its own
 * Git worktree, runs the allowed check there, and its changes reach the owner's branch only after
 * they approve the merge. A discarded run leaves nothing behind. Real local agent, mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const AGENT_DIR = fileURLToPath(new URL('../../agent/', import.meta.url));
const run = promisify(execFile);
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let base: string;
let repo: string;
let agent: ChildProcess | undefined;
let deviceId = '';
let projectId: string;

const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-worktree-'));
  repo = path.join(base, 'site');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Ada Owner');
  git('config', 'user.email', 'ada@example.com');
  git('config', 'commit.gpgsign', 'false');
  await writeFile(path.join(repo, 'README.md'), '# Site\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'Start the site');

  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();

  const env = { ...process.env, ACC_AGENT_CONFIG: path.join(base, 'agent.json') };
  const cli = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: AGENT_DIR, env });
  const { code } = (await (
    await page.request.post('/api/v1/devices/pairing-codes', { headers })
  ).json()) as { code: string };
  await cli('allow', 'site', repo);
  await cli('git-write', 'site', 'on');
  // The check lists the folder it runs in, so the test can see it ran in the worktree.
  await cli(
    'task',
    'add',
    'check',
    '--folder',
    'site',
    '--',
    process.execPath,
    '-e',
    "console.log(require('fs').readdirSync('.').sort().join(' '))",
  );
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Worktree PC');
  agent = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'start'], {
    cwd: AGENT_DIR,
    env,
    stdio: 'ignore',
  });
  await expect
    .poll(async () => {
      const { devices } = (await (await page.request.get('/api/v1/devices')).json()) as {
        devices: { id: string; name: string; online: boolean }[];
      };
      const device = devices.find((d) => d.name === 'Worktree PC');
      deviceId = device?.id ?? '';
      return device?.online ?? false;
    })
    .toBe(true);

  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Site' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  await page.request.post(`/api/v1/projects/${projectId}/resources`, {
    headers,
    data: { kind: 'repository', deviceId, root: 'site', label: 'Site repo' },
  });
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  agent?.kill();
  if (deviceId) await page.request.delete(`/api/v1/devices/${deviceId}`, { headers });
  if (projectId) {
    await page.request.patch(`/api/v1/projects/${projectId}`, {
      headers,
      data: { archived: true },
    });
  }
  await page.close();
  await rm(base, { recursive: true, force: true });
});

async function startDeveloper(task: string) {
  await page.goto('/activity');
  await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Developer' });
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Site' });
  await expect(page.getByLabel('Repository it may change')).toHaveValue(/[0-9a-f-]{36}/);
  await page.getByLabel('Task', { exact: true }).fill(task);
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/activity\/runs\/[0-9a-f-]{36}$/);
  // The run page itself, not the Activity page it came from (its lists say "Done" too).
  await expect(page.getByTestId('run-steps')).toBeVisible();
  await expect(page.getByText('Done', { exact: true })).toBeVisible();
}

test('the Developer changes files in its own worktree; the merge waits for approval', async () => {
  await startDeveloper('Add agent notes');
  const changes = page.getByTestId('run-changes');
  await expect(changes).toContainText('Site repo');
  await expect(changes.getByRole('list', { name: 'Changed files' })).toContainText(
    'AGENT_NOTES.md',
  );
  await expect(page.getByTestId('run-diff')).toContainText(
    '+Written by the agent for: Add agent notes',
  );
  // The check ran inside the worktree, where the new file already exists.
  await expect(page.getByRole('list', { name: 'Steps' })).toContainText('AGENT_NOTES.md README.md');

  // Nothing on the owner's side yet.
  expect(existsSync(path.join(repo, 'AGENT_NOTES.md'))).toBe(false);
  expect(git('status', '--porcelain')).toBe('');

  // The independent review ran by itself; its report and the measured check go with the merge.
  const review = page.getByTestId('review').locator('..');
  await expect(page.getByTestId('review-verdict')).toHaveText('Looks good');
  await expect(review).toContainText('Mock review: the change does what the task asks.');
  await expect(page.getByTestId('review-checks')).toContainText('check: passed');
  await expect(changes.getByTestId('risk')).toHaveText('Medium risk');
  await expect(changes).toContainText('Changes the branch you work on');

  await page.getByRole('button', { name: 'Merge into my branch' }).click();
  await expect(changes).toContainText('Merged into your branch.');
  await page.getByRole('button', { name: 'Good result' }).click();
  await expect(page.getByRole('button', { name: 'Good result' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await readFile(path.join(repo, 'AGENT_NOTES.md'), 'utf8')).toBe(
    'Written by the agent for: Add agent notes\n',
  );
  expect(git('log', '-1', '--format=%s')).toBe('Add agent notes');
  expect(git('branch', '--list', 'acc/*')).toBe('');
});

test('a discarded run changes nothing and removes its worktree', async () => {
  const head = git('rev-parse', 'HEAD');
  await startDeveloper('Try another idea');
  // The merge also waits in the Command Center, linking back to the run: "waiting for you"
  // turns the world to Activity (M47).
  await page.getByRole('navigation').getByRole('link', { name: 'Command Center' }).click();
  await page.getByRole('button', { name: /waiting for you/ }).click();
  const approval = page.getByTestId('approval').filter({ hasText: 'from “Developer” into main' });
  await expect(approval).toBeVisible();
  await approval.getByRole('link', { name: 'Review the changes' }).click();

  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('run-changes')).toContainText('Discarded');
  expect(git('rev-parse', 'HEAD')).toBe(head);
  expect(git('branch', '--list', 'acc/*')).toBe('');
});

test('a change to CI is critical: it merges only after typing the repository name', async () => {
  await startDeveloper('Add a workflow');
  const changes = page.getByTestId('run-changes');
  await expect(page.getByTestId('review-verdict')).toHaveText('Looks good');
  await expect(changes.getByTestId('risk')).toHaveText('Critical');
  await expect(changes).toContainText('Changes CI pipelines or Git hooks');
  const merge = page.getByRole('button', { name: 'Merge into my branch' });
  await expect(merge).toBeDisabled();
  await page.getByLabel('Critical: type “Site repo” to approve').fill('site repo');
  await merge.click();
  await expect(changes).toContainText('Merged into your branch.');
  expect(existsSync(path.join(repo, '.github', 'workflows', 'agent.yml'))).toBe(true);
});
