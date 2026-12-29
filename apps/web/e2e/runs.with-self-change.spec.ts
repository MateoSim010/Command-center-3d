import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Changing the Command Center itself (Phase 9 · M53): the owner chooses its repository and check
 * in Settings, asks for a change in a chat, and a small change with a green check lands by their
 * rule. Real local agent, real Git, mock Claude.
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
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-self-'));
  repo = path.join(base, 'cc');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Ada Owner');
  git('config', 'user.email', 'ada@example.com');
  git('config', 'commit.gpgsign', 'false');
  await writeFile(path.join(repo, 'README.md'), '# Command Center\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'Start');

  page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });

  const env = { ...process.env, ACC_AGENT_CONFIG: path.join(base, 'agent.json') };
  const cli = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: AGENT_DIR, env });
  const { code } = (await (
    await page.request.post('/api/v1/devices/pairing-codes', { headers })
  ).json()) as { code: string };
  await cli('allow', 'cc', repo);
  await cli('git-write', 'cc', 'on');
  await cli('task', 'add', 'check', '--folder', 'cc', '--', process.execPath, '-e', '0');
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Dev PC');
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
      const device = devices.find((d) => d.name === 'Dev PC');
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
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Command Center' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  await page.request.post(`/api/v1/projects/${projectId}/resources`, {
    headers,
    data: { kind: 'repository', deviceId, root: 'cc', label: 'CC code' },
  });
});

test.afterAll(async () => {
  await page.request.put('/api/v1/self', { headers, data: { repositoryId: null, check: null } });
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

test('a change asked for in a chat lands by the owner’s rule', async () => {
  // Settings: choose the repository and the check.
  await page.goto('/settings');
  const card = page
    .getByRole('heading', { name: 'Change the Command Center itself' })
    .locator('..');
  await expect(card.getByTestId('self-status')).toContainText('Choose the repository');
  await card
    .getByLabel('Repository with the Command Center’s code')
    .selectOption({ label: 'CC code · Command Center (Dev PC)' });
  await card.getByLabel('Check that must pass').selectOption('check');
  await expect(card.getByTestId('self-status')).toHaveText('Ready: ask for a change in any chat.');
  await expect(card.getByLabel(/Merge small changes by themselves/)).toBeChecked();

  // A chat: the reply proposes the change; the owner starts it.
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill('Give me a change reply');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });
  const change = reply.getByTestId('change-request');
  await expect(change).toContainText('Change to the Command Center · Agent notes');
  await expect(change).toContainText(
    'The Developer works in a copy of “CC code” and runs “check”.',
  );
  await change.getByRole('button', { name: 'Make this change' }).click();

  await expect(change.getByTestId('change-outcome')).toContainText('Merged by your rule', {
    timeout: 30_000,
  });
  await expect(change).toContainText('AGENT_NOTES.md');
  expect(await readFile(path.join(repo, 'AGENT_NOTES.md'), 'utf8')).toContain(
    'Add a short notes file for the agents.',
  );
  expect(git('log', '-1', '--format=%s')).toBe('Agent notes');
});
