import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Screen tasks from a conversation (Phase 9 · M52): a reply proposes a task, the owner approves
 * it once with Start, the screen agent works on its own in the chat, and asks before it sends.
 * The task can be saved as an agent. Real local agent with a stand-in screen, mock Claude.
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

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-screen-'));
  page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });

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
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Screen PC');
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
      const device = devices.find((d) => d.name === 'Screen PC');
      deviceId = device?.id ?? '';
      return device?.online ?? false;
    })
    .toBe(true);
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  agent?.kill();
  if (deviceId) await page.request.delete(`/api/v1/devices/${deviceId}`, { headers });
  await page.close();
  await rm(base, { recursive: true, force: true });
});

test('a screen task from a chat is approved once and asks before it sends', async () => {
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill('Give me a screen reply');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });

  const card = reply.getByTestId('screen-task');
  await expect(card).toContainText('Screen task · Weekly report');
  await expect(card.getByLabel('What the screen agent does')).toHaveValue(
    'Send the weekly report: open the mail app and press Send.',
  );
  await expect(card.getByLabel('Computer')).toHaveValue(deviceId);
  await expect(card).toContainText('You approve this task once');

  // Saved as an agent, it is used for the run and listed with the agents.
  await card.getByRole('button', { name: 'Save as screen agent' }).click();
  await card.getByLabel('Name of the agent').fill('Report sender');
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.getByRole('status')).toContainText('Saved as “Report sender”');
  await expect(card).toContainText('Agent: Report sender');

  // One approval: it works on its own, but a send waits for the owner even while watched.
  await card.getByRole('button', { name: 'Start' }).click();
  const panel = card.getByTestId('desktop-session');
  await expect(panel.getByTestId('desktop-state')).toHaveText('Waiting for you', {
    timeout: 15_000,
  });
  await expect(panel.getByTestId('desktop-step')).toContainText('Asks: Send the weekly report');
  await expect(panel.getByLabel('Ask me before each step')).not.toBeChecked();
  await panel.getByRole('button', { name: 'Allow' }).click();

  await expect(card.getByTestId('run-status')).toHaveText('Done', { timeout: 15_000 });
  await expect(card).toContainText('Mock screen answer: the weekly report is sent.');

  // After a reload the card still shows the run, not a new Start.
  await page.reload();
  const again = page.getByTestId('screen-task');
  await expect(again.getByTestId('run-status')).toHaveText('Done');
  await expect(again.getByRole('button', { name: 'Start' })).toHaveCount(0);
  await again.getByRole('link', { name: 'Open run' }).click();
  await expect(page).toHaveURL(/\/activity\/runs\//);
  await expect(page.getByText('Report sender').first()).toBeVisible();
});
