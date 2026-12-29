import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Desktop control acceptance (Phase 5 · M26): the Desktop operator works on a computer the
 * owner turned desktop control on for. Each step waits for the owner's yes in the run's desktop
 * panel, with the screenshot and where it will click; turning that off lets it finish. Real
 * local agent with a stand-in screen, mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const AGENT_DIR = fileURLToPath(new URL('../../agent/', import.meta.url));
const run = promisify(execFile);
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let base: string;
let agent: ChildProcess | undefined;
let deviceId = '';
let projectId: string;

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-desktop-'));
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();

  // The stand-in screen is for tests only; the real agent uses this computer's own desktop.
  const env = {
    ...process.env,
    ACC_AGENT_CONFIG: path.join(base, 'agent.json'),
    ACC_AGENT_DESKTOP_DRIVER: 'fake',
  };
  const cli = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: AGENT_DIR, env });
  const { code } = (await (
    await page.request.post('/api/v1/devices/pairing-codes', { headers })
  ).json()) as { code: string };
  await cli('desktop', 'on');
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Desk PC');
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
      const device = devices.find((d) => d.name === 'Desk PC');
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
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Desk work' } })
    ).json()) as { project: { id: string } }
  ).project.id;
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

test('the desktop operator waits for each step, then finishes when trusted', async () => {
  await page.goto('/activity');
  await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Desktop operator' });
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Desk work' });
  await page.getByLabel('Computer to operate').selectOption({ label: 'Desk PC' });
  await expect(page.getByTestId('desktop-ready')).toHaveText('Ready: the desktop can be used.');
  await expect(page.getByLabel('Ask me before each step')).toBeChecked();
  await page.getByLabel('Task', { exact: true }).fill('Search for hello');
  await page.getByRole('button', { name: 'Start' }).click();

  // The run page shows the screen, where the agent wants to click, and waits.
  const panel = page.getByTestId('desktop-session');
  await expect(panel.getByTestId('desktop-state')).toHaveText('Waiting for you');
  await expect(panel.getByTestId('desktop-step')).toContainText('Next step: Click at 100,50');
  await expect(panel.getByRole('img', { name: 'Latest screenshot of Desk PC' })).toBeVisible();
  await expect(panel.getByTestId('desktop-marker')).toBeVisible();
  await expect(panel).toContainText('I will click the search box.');

  await panel.getByRole('button', { name: 'Allow' }).click();
  await expect(panel.getByTestId('desktop-step')).toContainText('Next step: Type "hello"');

  // It also shows in the Live Agent View.
  await page.goto('/activity/live');
  const live = page.getByTestId('desktop-session');
  await expect(live.getByTestId('desktop-state')).toHaveText('Waiting for you');
  await live.getByRole('button', { name: 'Take over' }).click();
  await expect(live.getByTestId('desktop-state')).toHaveText('You have control');
  await live.getByRole('button', { name: 'Give back' }).click();
  await expect(live.getByTestId('desktop-state')).toHaveText('Waiting for you');

  // Trusting it with the rest lets it finish on its own.
  // The box follows the session on the server, so it changes once the server has it.
  await live.getByLabel('Ask me before each step').click();
  await expect(page.getByTestId('desktop-session')).toHaveCount(0);
  await page.goto('/activity');
  await page
    .getByRole('link', { name: /Search for hello/ })
    .first()
    .click();
  await expect(page.getByText('Mock desktop answer: typed hello and pressed Enter.')).toBeVisible();
});
