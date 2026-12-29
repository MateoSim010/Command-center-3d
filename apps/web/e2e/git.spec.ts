import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Git acceptance (Phase 2 · M9): link a repository through the real agent, review a change and
 * its diff, request a commit, approve it, and see it in the history; then run an allowed task
 * after approval and read its output. Nothing changes on disk before the approval.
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
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-git-'));
  repo = path.join(base, 'shop');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Ada Owner');
  git('config', 'user.email', 'ada@example.com');
  git('config', 'commit.gpgsign', 'false');
  await writeFile(path.join(repo, 'README.md'), '# Shop\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'Start the shop');
  await writeFile(path.join(repo, 'README.md'), '# Shop\n\nOpening hours: 9 to 5.\n');

  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();

  // The owner allows the folder, Git changes in it, and one task — all on the computer itself.
  const env = { ...process.env, ACC_AGENT_CONFIG: path.join(base, 'agent.json') };
  const cli = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: AGENT_DIR, env });
  const { code } = (await (
    await page.request.post('/api/v1/devices/pairing-codes', { headers })
  ).json()) as { code: string };
  await cli('allow', 'shop', repo);
  await cli('git-write', 'shop', 'on');
  await cli(
    'task',
    'add',
    'check',
    '--folder',
    'shop',
    '--',
    process.execPath,
    '-e',
    'console.log("12 checks passed")',
  );
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Git PC');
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
      const device = devices.find((d) => d.name === 'Git PC');
      deviceId = device?.id ?? '';
      return device?.online ?? false;
    })
    .toBe(true);

  const created = (await (
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Shop' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
});

test.afterAll(async () => {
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

test('link a repository and review a change', async () => {
  await page.goto(`/projects/${projectId}`);
  await page.getByRole('button', { name: 'Link a folder' }).click();
  await page.getByLabel('Type').selectOption({ label: 'Git repository' });
  await page.getByLabel('Computer').selectOption(deviceId);
  await page.getByLabel('Name (optional)').fill('Shop code');
  await page.getByRole('button', { name: 'Link folder' }).click();

  const resource = page.getByTestId('resource');
  await expect(resource).toContainText('Shop code');
  await resource.getByRole('link', { name: 'Open' }).click();

  await expect(page.getByRole('heading', { name: 'shop' })).toBeVisible();
  await expect(page.getByTestId('branch')).toHaveText('main');
  const files = page.getByRole('list', { name: 'Changed files' });
  await expect(files).toContainText('README.md');
  await expect(page.getByTestId('diff')).toContainText('+Opening hours: 9 to 5.');
});

test('a commit waits for approval, then runs once', async () => {
  await page.getByLabel('Commit message').fill('Add opening hours');
  await page.getByRole('button', { name: 'Request commit of 1 files' }).click();

  const approval = page.getByTestId('approval');
  await expect(approval).toContainText('Commit 1 file to main: “Add opening hours”');
  await expect(approval).toContainText('Waiting for approval');
  // Requested, not done: the repository is unchanged.
  expect(git('log', '--format=%s')).toBe('Start the shop');

  await approval.getByRole('button', { name: 'Approve and run' }).click();
  await expect(page.getByText('No uncommitted changes.')).toBeVisible();
  expect(git('log', '--format=%s')).toBe('Add opening hours\nStart the shop');

  await page.getByRole('tab', { name: 'History' }).click();
  const history = page.getByRole('list', { name: 'History' });
  await history.getByRole('button', { name: /Add opening hours/ }).click();
  await page.getByRole('list', { name: 'Files in this commit' }).getByRole('button').click();
  await expect(page.getByTestId('diff')).toContainText('+Opening hours: 9 to 5.');
});

test('an allowed task runs after approval and shows its output', async () => {
  await page.getByRole('tab', { name: 'Tasks' }).click();
  await page.getByRole('button', { name: 'Run check' }).click();
  const approval = page.getByTestId('approval').filter({ hasText: 'Run task “check”' });
  await expect(approval).toContainText('Waiting for approval');
  await approval.getByRole('button', { name: 'Approve and run' }).click();
  const run = page.getByTestId('approval').filter({ hasText: 'Run task “check”' }).first();
  await expect(run).toContainText('Done', { timeout: 15_000 });
  await expect(run.getByTestId('approval-output')).toContainText('12 checks passed');
});

test('approvals and Git actions are in the audit log', async () => {
  await page.goto('/settings/audit');
  await page.getByLabel('Category').selectOption({ label: 'Approvals' });
  const log = page.getByRole('table', { name: 'Audit log' });
  await expect(log.locator('tr[data-action="approval.approve"]')).toHaveCount(2);
  await page.getByLabel('Category').selectOption({ label: 'Git' });
  await expect(log.locator('tr[data-action="git.commit"]')).toHaveCount(1);
});
