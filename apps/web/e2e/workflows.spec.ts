import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

/**
 * Workflows acceptance (Phase 4 · M16): a script in a repository's workflows/ folder runs on the
 * owner's computer without AI. Its first version waits for the owner's approval of that exact
 * code; later runs of the same version start at once; a changed file is a new version.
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

const SCRIPT = `// Says hello to whoever the input names.
const input = JSON.parse(process.env.ACC_WORKFLOW_INPUT || 'null') || {};
console.log('hello from the workflow');
console.log('::result::' + JSON.stringify({ greeting: 'Hello, ' + (input.name || 'world') }));
`;

test.beforeAll(async ({ browser }) => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-e2e-workflows-'));
  repo = path.join(base, 'tools');
  await mkdir(path.join(repo, 'workflows'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await writeFile(path.join(repo, 'workflows', 'hello.js'), SCRIPT);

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
  await cli('allow', 'tools', repo);
  await cli('workflows', 'tools', 'on');
  await cli('pair', 'http://127.0.0.1:5174', code, '--name', 'Workflow PC');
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
      const device = devices.find((d) => d.name === 'Workflow PC');
      deviceId = device?.id ?? '';
      return device?.online ?? false;
    })
    .toBe(true);

  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Tools' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  await page.request.post(`/api/v1/projects/${projectId}/resources`, {
    headers,
    data: { kind: 'repository', deviceId, root: 'tools', label: 'Tools repo' },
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

test('a new workflow version runs only after the owner approves its code', async () => {
  await page.goto('/workflows');
  const item = page.getByTestId('workflow-item').filter({ hasText: 'hello.js' });
  await expect(item).toContainText('Says hello to whoever the input names.');
  await expect(item).toContainText('not approved yet');
  await item.click();

  await expect(page.getByTestId('workflow-editor')).toHaveValue(/::result::/);
  await page.getByLabel('Input (JSON)').fill('{"name": "Ada"}');
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page).toHaveURL(/\/workflows\/runs\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Awaiting approval');
  await expect(
    page.getByText('Code that has not run before will run on your computer'),
  ).toBeVisible();

  await page.getByLabel('I reviewed the changes and the reasons above').check();
  await page.getByRole('button', { name: 'Approve and run' }).click();
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Done');
  await expect(page.getByTestId('workflow-result')).toContainText('"greeting": "Hello, Ada"');
  await expect(page.getByTestId('workflow-output')).toContainText('hello from the workflow');
});

test('the approved version runs at once; a changed file needs approval again', async () => {
  await page.goto('/workflows');
  const item = page.getByTestId('workflow-item').filter({ hasText: 'hello.js' });
  await expect(item).toContainText('this version is approved');
  await item.click();
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page).toHaveURL(/\/workflows\/runs\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Done');
  await expect(page.getByTestId('workflow-result')).toContainText('Hello, world');

  await writeFile(path.join(repo, 'workflows', 'hello.js'), SCRIPT.replace('Hello, ', 'Goodbye, '));
  await page.goto('/workflows');
  await expect(page.getByTestId('workflow-item').filter({ hasText: 'hello.js' })).toContainText(
    'not approved yet',
  );
  await page.getByTestId('workflow-item').filter({ hasText: 'hello.js' }).click();
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page).toHaveURL(/\/workflows\/runs\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Awaiting approval');

  // The approval shows the new code; rejecting it cancels the run, and nothing ran.
  await expect(page.getByText(/Goodbye, /).first()).toBeVisible();
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Canceled');
  await expect(page.getByTestId('workflow-output')).toHaveCount(0);
});

test('triggers: a webhook starts the workflow with its token; a schedule shows its next time', async () => {
  // Approve the current version first (the previous test left a changed, unapproved file).
  await writeFile(path.join(repo, 'workflows', 'hello.js'), SCRIPT);
  await page.goto('/workflows');
  await page.getByTestId('workflow-item').filter({ hasText: 'hello.js' }).click();
  await expect(page.getByText('this version is approved')).toBeVisible();

  await page.getByRole('combobox', { name: 'Trigger' }).selectOption('webhook');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const token = page.getByTestId('webhook-token');
  await expect(token).toContainText('Authorization: Bearer');
  const text = (await token.textContent()) ?? '';
  const bearer = /Bearer ([\w-]+)/.exec(text)?.[1] ?? '';
  const hookPath = /(\/api\/v1\/hooks\/workflows\/[0-9a-f-]{36})/.exec(text)?.[1] ?? '';
  expect(bearer.length).toBeGreaterThan(30);

  const refused = await page.request.post(hookPath, { data: { name: 'Eve' } });
  expect(refused.status()).toBe(404);
  const fired = await page.request.post(hookPath, {
    headers: { authorization: `Bearer ${bearer}` },
    data: { name: 'Grace' },
  });
  expect(fired.status()).toBe(202);
  const { runId } = (await fired.json()) as { runId: string };
  await page.goto(`/workflows/runs/${runId}`);
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Done');
  await expect(page.getByTestId('workflow-run-trigger')).toContainText('webhook');
  await expect(page.getByTestId('workflow-result')).toContainText('Hello, Grace');

  // Run again: the same input, a new run.
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(page).not.toHaveURL(new RegExp(runId));
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Done');
  await expect(page.getByTestId('workflow-run-trigger')).toContainText('retry');
  await expect(page.getByTestId('workflow-result')).toContainText('Hello, Grace');

  await page.getByRole('link', { name: 'hello.js' }).first().click();
  await page.getByLabel('When (cron)').fill('0 0 1 1 *');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const schedule = page.getByTestId('workflow-trigger').filter({ hasText: '0 0 1 1 *' });
  await expect(schedule).toContainText(/next in /);
  await schedule.getByLabel('On').click();
  await expect(schedule).toContainText('off');
  await schedule.getByRole('button', { name: 'Delete trigger' }).click();
  await expect(schedule).toHaveCount(0);
});

test('the Studio creates, edits, compares and drafts workflows; saved code still needs approval', async () => {
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  await page.goto('/workflows');
  await page.getByLabel('File name').fill('words.mjs');
  await page.getByRole('button', { name: 'New workflow' }).click();
  await expect(page.getByRole('heading', { name: 'words.mjs' })).toBeVisible();
  const editor = page.getByTestId('workflow-editor');
  await expect(editor).toHaveValue(/ACC_WORKFLOW_INPUT/);

  // Write with AI: the draft fills the editor, unsaved, with its cost shown.
  await page.getByLabel('What should it do?').fill('Count the words in input.text');
  await page.getByRole('button', { name: 'Write draft' }).click();
  await expect(page.getByTestId('workflow-draft')).toContainText('Mock draft');
  await expect(editor).toHaveValue(/Counts the words/);
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);
  await expect(page.getByTestId('workflow-costs')).not.toContainText('$0.00 ·');
  expect(await readFile(path.join(repo, 'workflows', 'words.mjs'), 'utf8')).toContain(
    'Counts the words',
  );

  // Saved is not approved: the run waits and shows the code.
  await page.getByLabel('Input (JSON)').fill('{"text": "one two three"}');
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Awaiting approval');
  await page.getByLabel('I reviewed the changes and the reasons above').check();
  await page.getByRole('button', { name: 'Approve and run' }).click();
  await expect(page.getByTestId('workflow-run-status')).toHaveText('Done');
  await expect(page.getByTestId('workflow-result')).toContainText('"words": 3');

  // An edit is compared with the approved version.
  await page.getByRole('link', { name: 'words.mjs' }).first().click();
  await editor.fill((await editor.inputValue()).replace('Counts the words', 'Counts all words'));
  await page.getByRole('button', { name: 'Compare with approved' }).click();
  const diff = page.getByTestId('workflow-diff');
  await expect(diff).toContainText('- // Counts the words');
  await expect(diff).toContainText('+ // Counts all words');
});

test('the library exports, inspects and imports workflows; versions can be compared', async () => {
  const listed = (await (await page.request.get('/api/v1/workflows')).json()) as {
    workflows: { repositoryId: string; file: string }[];
  };
  const hello = listed.workflows.find((w) => w.file === 'hello.js')!;
  const exported = await page.request.get(
    `/api/v1/resources/${hello.repositoryId}/workflows/hello.js/export`,
  );
  expect(exported.ok()).toBe(true);
  const pkg = (await exported.json()) as { content: string };
  // A risky change to the shared copy is flagged before anything is saved.
  pkg.content = pkg.content.replace(
    "console.log('hello from the workflow');",
    "require('node:child_process').execSync('echo hi');",
  );
  const hash = createHash('sha256').update(pkg.content).digest('hex');

  await page.goto('/workflows');
  await page.getByLabel('Workflow file (.json)').setInputFiles({
    name: 'hello.workflow.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...pkg, hash })),
  });
  await expect(page.getByTestId('workflow-inspection').first()).toContainText(
    'Starts other programs',
  );
  await page.getByLabel('Save as (optional)').fill('hello-copy.js');
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('heading', { name: 'hello-copy.js' })).toBeVisible();
  await expect(page.getByText('this version is not approved yet')).toBeVisible();
  expect(await readFile(path.join(repo, 'workflows', 'hello-copy.js'), 'utf8')).toContain(
    'execSync',
  );

  // The original keeps its approved versions; an older one can be compared with the editor.
  await page.goto(`/workflows/${hello.repositoryId}/hello.js`);
  const versions = page.getByTestId('workflow-version');
  await expect(versions.first()).toBeVisible();
  await expect(versions.first()).toContainText('current file');
  await versions.last().getByRole('button', { name: 'Compare' }).click();
  await expect(
    page.getByTestId('workflow-diff').or(page.getByText('Same as the approved version.')),
  ).toBeVisible();
});

test('the live view shows new work as it happens, without reloading', async () => {
  await page.goto('/activity');
  await page.getByRole('link', { name: 'Live view' }).click();
  await expect(page.getByTestId('live-status')).toHaveAttribute('data-status', 'live');
  await expect(page.getByTestId('live-workflow-run')).toHaveCount(0);

  // Started elsewhere (here: the API): the unapproved copy waits, and the page shows it at once.
  const listed = (await (await page.request.get('/api/v1/workflows')).json()) as {
    workflows: { repositoryId: string; file: string; hash: string }[];
  };
  const copy = listed.workflows.find((w) => w.file === 'hello-copy.js')!;
  const started = await page.request.post(`/api/v1/resources/${copy.repositoryId}/workflows/runs`, {
    headers,
    data: { file: copy.file, hash: copy.hash },
  });
  const { run } = (await started.json()) as { run: { id: string } };
  await expect(page.getByTestId('live-workflow-run')).toContainText('hello-copy.js', {
    timeout: 4000,
  });
  await expect(page.getByText('Waiting for you')).toBeVisible({ timeout: 4000 });

  await page.request.post(`/api/v1/workflow-runs/${run.id}/cancel`, { headers });
  await expect(page.getByTestId('live-workflow-run')).toHaveCount(0, { timeout: 4000 });
});

test('the project overview shows what needs attention, the work and this month’s AI costs', async () => {
  await page.goto(`/projects/${projectId}`);
  const overview = page.getByTestId('project-overview');
  // The imported copy still waits for approval (started in the live-view test).
  await expect(overview.getByTestId('attention-item').first()).toContainText(
    'Waiting for your approval',
  );
  await expect(overview).toContainText('Workflow runs (7 days)');
  // Writing a workflow with AI (the Studio test) is this project's only AI cost.
  await expect(page.getByTestId('overview-costs')).toContainText('chats $0.00 · agents $0.00');
  await expect(page.getByTestId('overview-costs')).not.toContainText(/AI this month: \$0\.00 \(/);
});
