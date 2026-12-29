import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Local agent acceptance (Phase 2 · M6): pair a computer from the UI, run the real agent CLI
 * against a temporary "vault", browse and read a note through it, then remove the device and
 * check the agent is cut off. The agent connects through the web dev server (WebSocket proxy).
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const AGENT_DIR = fileURLToPath(new URL('../../agent/', import.meta.url));
const run = promisify(execFile);

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let base: string;
let configFile: string;
let agent: ChildProcess | undefined;
let agentExit: Promise<number | null>;

const cli = (...args: string[]) =>
  run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: AGENT_DIR,
    env: { ...process.env, ACC_AGENT_CONFIG: configFile },
  });

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-agent-'));
  configFile = path.join(base, 'config', 'config.json');
  const vault = path.join(base, 'Vault');
  await mkdir(path.join(vault, 'Projects'), { recursive: true });
  await writeFile(path.join(vault, 'Projects', 'Plan.md'), '# Relaunch plan\n\nSee [[Roadmap]].\n');
  await writeFile(path.join(vault, '.env'), 'SECRET=never-shown');
  // A cube as an ASCII STL (12 triangles), and a glTF that points to a file outside itself (M44).
  const corners = [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => [x, y, z])));
  const faces = [
    [0, 1, 3],
    [0, 3, 2],
    [4, 6, 7],
    [4, 7, 5],
    [0, 4, 5],
    [0, 5, 1],
    [2, 3, 7],
    [2, 7, 6],
    [0, 2, 6],
    [0, 6, 4],
    [1, 5, 7],
    [1, 7, 3],
  ];
  const stl = [
    'solid cube',
    ...faces.flatMap((f) => [
      'facet normal 0 0 0',
      'outer loop',
      ...f.map((i) => `vertex ${corners[i]!.join(' ')}`),
      'endloop',
      'endfacet',
    ]),
    'endsolid cube',
  ].join('\n');
  await writeFile(path.join(vault, 'Projects', 'Cube.stl'), stl);
  await writeFile(
    path.join(vault, 'Projects', 'Linked.gltf'),
    JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ uri: 'https://example.com/a.bin', byteLength: 4 }],
    }),
  );

  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
});

test.afterAll(async () => {
  agent?.kill();
  await page.close();
  await rm(base, { recursive: true, force: true });
});

test('pair a computer and see it online with its allowed folders', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('No computers paired yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Pair a computer' }).click();
  const steps = page.getByTestId('pairing');
  const pairCommand = await steps.locator('pre').nth(1).textContent();
  const [, url, code] = /pair (\S+) ([A-Z0-9-]+)/.exec(pairCommand ?? '') ?? [];
  expect(url).toBe('http://127.0.0.1:5174');

  await cli('allow', 'Vault', path.join(base, 'Vault'));
  const paired = await cli('pair', url!, code!, '--name', 'E2E PC');
  expect(paired.stdout).toContain('Paired as "E2E PC"');

  agent = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'start'], {
    cwd: AGENT_DIR,
    env: { ...process.env, ACC_AGENT_CONFIG: configFile },
    stdio: 'ignore',
  });
  agentExit = new Promise((r) => agent!.once('exit', r));

  await steps.getByRole('button', { name: 'Done' }).click();
  const device = page.getByTestId('device');
  await expect(device).toContainText('E2E PC');
  await expect(device.getByTestId('device-status')).toHaveText('Online', { timeout: 15_000 });
  await expect(device.getByRole('list', { name: 'Allowed folders' })).toContainText('Vault');
});

test('browse and read a note; secrets are never listed', async () => {
  await page.getByTestId('device').getByRole('link', { name: 'Browse' }).click();
  await expect(page.getByRole('heading', { name: 'E2E PC' })).toBeVisible();
  const files = page.getByRole('list', { name: 'Files in Vault' });
  await expect(files.getByRole('button', { name: 'Projects' })).toBeVisible();
  await expect(files).not.toContainText('.env');

  await files.getByRole('button', { name: 'Projects' }).click();
  await page
    .getByRole('list', { name: 'Files in Projects' })
    .getByRole('button', { name: /Plan\.md/ })
    .click();
  await expect(page.getByTestId('file-content')).toContainText('See [[Roadmap]].');
});

test('the reads are in the audit log', async () => {
  await page.goto('/settings/audit');
  await page.getByLabel('Category').selectOption({ label: 'Local files' });
  const log = page.getByRole('table', { name: 'Audit log' });
  await expect(log.locator('tr[data-action="local.read"]').first()).toContainText(
    'Projects/Plan.md',
  );
});

test('opens 3D models from the computer; models that point elsewhere are refused (M44)', async () => {
  await page.goto('/settings');
  await page.getByTestId('device').getByRole('link', { name: 'Browse' }).click();
  await page
    .getByRole('list', { name: 'Files in Vault' })
    .getByRole('button', { name: 'Projects' })
    .click();
  const files = page.getByRole('list', { name: 'Files in Projects' });
  await files.getByRole('button', { name: /Cube\.stl/ }).click();
  const viewer = page.getByTestId('viewer-3d');
  await expect(viewer).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  await expect(viewer.getByTestId('model-info')).toHaveText('12 triangles · 1 × 1 × 1');
  await viewer.getByRole('button', { name: 'Reset view' }).click();

  await files.getByRole('button', { name: /Linked\.gltf/ }).click();
  await expect(page.getByTestId('viewer-3d')).toHaveAttribute('data-state', 'error');
  await expect(page.getByTestId('viewer-3d').getByRole('alert')).toContainText(
    'points to other files',
  );
});

test('a file from the computer is kept as a read-only result (M45)', async () => {
  await page.goto('/settings');
  await page.getByTestId('device').getByRole('link', { name: 'Browse' }).click();
  await page
    .getByRole('list', { name: 'Files in Vault' })
    .getByRole('button', { name: 'Projects' })
    .click();
  const files = page.getByRole('list', { name: 'Files in Projects' });
  await files.getByRole('button', { name: /Cube\.stl/ }).click();
  await page.getByRole('button', { name: 'Save as result' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved as version 1.' })).toBeVisible();
  await page.getByRole('link', { name: 'Open' }).click();

  await expect(page.getByRole('heading', { name: 'Cube.stl' })).toBeVisible();
  await expect(page.getByText('Your file · read-only preview')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByText('File Vault/Projects/Cube.stl on E2E PC')).toBeVisible();
  const viewer = page.getByTestId('viewer-3d');
  await expect(viewer).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
});

test('removing the device disconnects the agent for good', async () => {
  await page.goto('/settings');
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('device').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No computers paired yet.')).toBeVisible();
  // Exit code 2: the server no longer accepts this computer.
  expect(await agentExit).toBe(2);
});
