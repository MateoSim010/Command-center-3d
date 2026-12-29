import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Local MCP servers (Phase 5 · M36): the owner sets an MCP server up on a computer with
 * `acc-agent mcp add`, then connects it on the Integrations page. Real local agent and a small
 * stdio MCP server.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const AGENT_DIR = fileURLToPath(new URL('../../agent/', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../agent/test/fixtures/mcp-stdio.mjs', import.meta.url));
const run = promisify(execFile);
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let base: string;
let agent: ChildProcess | undefined;
let deviceId = '';

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-mcp-'));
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
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Tool PC');
  await cli(
    'mcp',
    'add',
    'fixture',
    '--env',
    'FIXTURE_SECRET=local',
    '--',
    process.execPath,
    FIXTURE,
  );
  expect((await cli('mcp')).stdout).toContain('fixture');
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
      const device = devices.find((d) => d.name === 'Tool PC');
      deviceId = device?.id ?? '';
      return device?.online ?? false;
    })
    .toBe(true);
});

test.afterAll(async () => {
  const { integrations } = (await (await page.request.get('/api/v1/integrations')).json()) as {
    integrations: { id: string }[];
  };
  for (const i of integrations) {
    await page.request.delete(`/api/v1/integrations/${i.id}`, { headers });
  }
  agent?.kill();
  if (deviceId) await page.request.delete(`/api/v1/devices/${deviceId}`, { headers });
  await page.close();
  await rm(base, { recursive: true, force: true });
});

test('connects an MCP server that runs on a paired computer', async () => {
  await page.goto('/settings');
  await expect(page.getByText('MCP servers: fixture')).toBeVisible();

  await page.goto('/integrations');
  await page.getByLabel('Name', { exact: true }).fill('Toolbox');
  await page.getByLabel('On a paired computer').check();
  await expect(page.getByLabel('Computer', { exact: true })).toHaveValue(deviceId);
  await expect(page.getByLabel('MCP server on that computer')).toHaveValue('fixture');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();

  const card = page.getByRole('region', { name: 'Toolbox' });
  await expect(card.getByText('fixture on Tool PC')).toBeVisible();
  await expect(card.getByTestId('integration-status')).toHaveText('Connected');
  await expect(card.getByText('echo', { exact: true })).toBeVisible();
  // No token for a server on a computer.
  await expect(card.getByRole('button', { name: 'Add token' })).toHaveCount(0);
  await card.getByLabel('Permission for echo').selectOption('allow');
  await expect(card.getByLabel('Permission for echo')).toHaveValue('allow');

  // Phone width: nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  // The phone layout comes in after the resize: wait for its tab bar, then measure.
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
});
