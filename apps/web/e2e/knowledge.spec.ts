import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Knowledge acceptance (Phase 2 · M7): link a vault folder to a project, sync it through the
 * real agent, search in Dutch and English, and follow links and backlinks between notes.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const AGENT_DIR = fileURLToPath(new URL('../../agent/', import.meta.url));
const run = promisify(execFile);
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let base: string;
let agent: ChildProcess | undefined;
let deviceId: string;
let projectId: string;

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-knowledge-'));
  const notes = path.join(base, 'Vault', 'Research');
  await mkdir(path.join(notes, 'Sub'), { recursive: true });
  await mkdir(path.join(notes, '.obsidian'), { recursive: true });
  await writeFile(
    path.join(notes, 'Plan.md'),
    '---\ntitle: Relaunch plan\nowner: Ada\n---\nWe follow the [[Roadmap]]. #launch\n',
  );
  await writeFile(
    path.join(notes, 'Sub', 'Roadmap.md'),
    '# Roadmap\n\nMilestones; see [[Plan]].\n',
  );
  await writeFile(
    path.join(notes, 'Risks.md'),
    '# Risico’s\n\nDe lanceringen worden vertraagd door de leverancier.\n',
  );
  await writeFile(path.join(notes, '.obsidian', 'workspace.md'), 'editor state');

  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();

  // Pair and start an agent that allows the temporary vault.
  const env = { ...process.env, ACC_AGENT_CONFIG: path.join(base, 'agent.json') };
  const cli = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: AGENT_DIR, env });
  const { code } = (await (
    await page.request.post('/api/v1/devices/pairing-codes', { headers })
  ).json()) as { code: string };
  await cli('allow', 'Vault', path.join(base, 'Vault'));
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Knowledge PC');
  agent = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'start'], {
    cwd: AGENT_DIR,
    env,
    stdio: 'ignore',
  });
  await expect
    .poll(async () => {
      const { devices } = (await (await page.request.get('/api/v1/devices')).json()) as {
        devices: { id: string; online: boolean }[];
      };
      deviceId = devices[0]?.id ?? '';
      return devices[0]?.online ?? false;
    })
    .toBe(true);

  const created = (await (
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Research' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
});

test.afterAll(async () => {
  // Later specs start without a provider.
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

test('link a vault folder to a project and sync it', async () => {
  await page.goto(`/projects/${projectId}`);
  await page.getByRole('button', { name: 'Link a folder' }).click();
  await expect(page.getByLabel('Computer')).toHaveValue(deviceId);
  await page.getByLabel('Subfolder (optional)').fill('Research');
  await page.getByLabel('Name (optional)').fill('Research notes');
  await page.getByRole('button', { name: 'Link folder' }).click();

  const resource = page.getByTestId('resource');
  await expect(resource).toContainText('Research notes');
  await expect(resource.getByTestId('resource-status')).toHaveText('Not synced yet');
  await resource.getByRole('button', { name: 'Sync' }).click();
  await expect(resource.getByTestId('resource-status')).toContainText('Synced');
  await expect(resource.getByTestId('resource-status')).toContainText('3 notes');
});

test('search in Dutch finds the note and highlights the match', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Knowledge' }).click();
  await page.getByRole('searchbox', { name: 'Search notes' }).fill('lancering');
  await page.keyboard.press('Enter');
  const results = page.getByRole('list', { name: 'Search results' });
  await expect(results.getByRole('listitem')).toHaveCount(1);
  await expect(results).toContainText('Risico’s');
  await expect(results.locator('mark')).toHaveText('lanceringen');
  await expect(results).toContainText('Research · Research notes · Risks.md');
});

test('open a note, follow its link, and come back through the backlink', async () => {
  await page.getByRole('searchbox', { name: 'Search notes' }).fill('relaunch');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: /Relaunch plan/ }).click();

  await expect(page.getByRole('heading', { name: 'Relaunch plan' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Tags' })).toContainText('#launch');
  await expect(page.getByLabel('Properties')).toContainText('Ada');
  await expect(page.getByTestId('note-content')).toContainText('We follow the [[Roadmap]].');

  await page
    .getByRole('list', { name: 'Links', exact: true })
    .getByRole('link', { name: 'roadmap' })
    .click();
  await expect(page.getByRole('heading', { name: 'Roadmap' })).toBeVisible();
  await page
    .getByRole('list', { name: 'Backlinks' })
    .getByRole('link', { name: 'Relaunch plan' })
    .click();
  await expect(page.getByRole('heading', { name: 'Relaunch plan' })).toBeVisible();
});

test('a project chat answers with relevant notes and shows them as sources', async () => {
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  const { conversation } = (await (
    await page.request.post('/api/v1/conversations', { headers, data: { projectId } })
  ).json()) as { conversation: { id: string } };
  await page.goto(`/chats/${conversation.id}`);

  await expect(page.getByLabel('Use project notes')).toBeChecked();
  await page.getByLabel('Message', { exact: true }).fill('Why are the lanceringen delayed?');
  await page.keyboard.press('Enter');
  const reply = page.getByRole('list', { name: 'Messages' }).locator('[data-role="assistant"]');
  await expect(reply).toHaveAttribute('data-status', 'complete');
  // The mock echoes what it received: the excerpt was sent along with the question.
  await expect(reply).toContainText('De lanceringen worden vertraagd door de leverancier.');

  const sources = reply.getByTestId('reply-sources');
  await sources.getByText('Sources (1)').click();
  const list = sources.getByRole('list', { name: 'Sources' });
  await expect(list).toContainText('Research notes · Risks.md · Knowledge PC');
  await expect(list).toContainText('Highly relevant');
  await list.getByRole('link', { name: /\[1\] Risico’s/ }).click();
  await expect(page.getByRole('heading', { name: 'Risico’s' })).toBeVisible();

  await page.goBack();
  await page.getByLabel('Use project notes').uncheck();
  await page.getByLabel('Message', { exact: true }).fill('And the budget?');
  await page.keyboard.press('Enter');
  const second = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .nth(1);
  await expect(second).toHaveAttribute('data-status', 'complete');
  await expect(second.getByTestId('reply-sources')).toHaveText(
    'Project notes were off for this reply.',
  );
});
