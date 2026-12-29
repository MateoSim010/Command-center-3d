import { expect, type Page, test } from '@playwright/test';

/**
 * Activity Center acceptance (Phase 3 · M12): give an agent a task in a project, follow its
 * steps, stop a run that is still working, and create a custom agent. Runs against the mock
 * Anthropic API, which scripts the agent's turns (see packages/ai/src/testing/serve.ts).
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let projectId: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();

  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  const created = (await (
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Agent playground' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
});

test.afterAll(async () => {
  // Later specs start without a provider.
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  if (projectId) {
    await page.request.patch(`/api/v1/projects/${projectId}`, {
      headers,
      data: { archived: true },
    });
  }
  await page.close();
});

test('the Activity Center lists the built-in specialists', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Activity' }).click();
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
  const agents = page.getByRole('list', { name: 'Agents' });
  await expect(agents).toContainText('Researcher');
  await expect(agents).toContainText('Code reader');
  await expect(agents).toContainText('Reviewer');
  await expect(page.getByText('No runs yet.')).toBeVisible();
});

test('an agent works through a task step by step', async () => {
  await page.getByLabel('Agent', { exact: true }).selectOption({ label: 'Researcher' });
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Agent playground' });
  await page.getByLabel('Task', { exact: true }).fill('Which folders does this project use?');
  await page.getByRole('button', { name: 'Start' }).click();

  await expect(page).toHaveURL(/\/activity\/runs\/[0-9a-f-]{36}$/);
  // The run page itself, not the Activity page it came from (its lists say "Done" too).
  await expect(page.getByTestId('run-steps')).toBeVisible();
  await expect(page.getByText('Done', { exact: true })).toBeVisible();
  const timeline = page.getByRole('list', { name: 'Steps' });
  await expect(timeline.getByTestId('run-event')).toHaveCount(3);
  await expect(timeline).toContainText('Let me look at the project first.');
  await expect(timeline).toContainText('list_project_folders');
  await expect(timeline).toContainText('Mock agent answer: the project has no linked folders');
  await expect(page.getByTestId('run-steps')).toHaveText('2 of 20 steps');
  await expect(page.getByText('claude-sonnet-5-5')).toBeVisible();
});

test('a working run can be stopped', async () => {
  await page.getByRole('link', { name: 'Activity' }).first().click();
  await page.getByLabel('Task', { exact: true }).fill('A long look through everything');
  await page.getByRole('button', { name: 'Start' }).click();

  await expect(page).toHaveURL(/\/activity\/runs\//);
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Activity' }).first().click();
  const runs = page.getByTestId('run-item');
  await expect(runs).toHaveCount(2);
  await expect(runs.first()).toContainText('Stopped');
  await expect(runs.last()).toContainText('Done');
});

test('create a custom agent with only some tools, then delete it', async () => {
  await page.getByRole('link', { name: 'New agent' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Note finder');
  await page.getByLabel('Description', { exact: true }).fill('Finds notes');
  await page
    .getByLabel('Instructions', { exact: true })
    .fill('Search the notes and quote what you find.');
  // A new agent starts with the note tools; keep only searching.
  await expect(page.getByRole('checkbox', { name: /search_notes/ })).toBeChecked();
  await page.getByRole('checkbox', { name: /read_note/ }).uncheck();
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(page).toHaveURL(/\/activity$/);
  const agents = page.getByRole('list', { name: 'Agents' });
  await expect(agents.getByRole('link', { name: /Note finder/ })).toContainText('2 tools');

  await agents.getByRole('link', { name: /Note finder/ }).click();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/activity$/);
  await expect(agents).not.toContainText('Note finder');
});

test('built-in agents cannot be deleted', async () => {
  await page
    .getByRole('list', { name: 'Agents' })
    .getByRole('link', { name: /Researcher/ })
    .click();
  await expect(page.getByText('A built-in specialist.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
});
