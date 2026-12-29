import { expect, type Page, test } from '@playwright/test';

/**
 * Tasks (Phase 10 · M54): a plan whose steps only read starts without approval, shows up as a
 * task in the Activity Center, and its page tells its history, result and priority. The mock
 * Anthropic API proposes three read-only steps (see packages/ai/src/testing/serve.ts).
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
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Task playground' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  if (projectId) {
    await page.request.patch(`/api/v1/projects/${projectId}`, {
      headers,
      data: { archived: true },
    });
  }
  await page.close();
});

test('the setting is on by default', async () => {
  await page.goto('/settings');
  await expect(page.getByLabel('Start plans that only read by themselves')).toBeChecked();
});

test('a plan that only reads starts by itself and becomes a task', async () => {
  await page.goto('/activity');
  await page.getByLabel('In project').selectOption({ label: 'Task playground' });
  await page.getByLabel('Goal').fill('Find out what needs my attention');
  await page.getByRole('button', { name: 'Make a plan' }).click();

  await expect(page).toHaveURL(/\/activity\/plans\/[0-9a-f-]{36}$/);
  // The address changes before the plan's page shows: wait for its heading.
  await expect(
    page.getByRole('heading', { level: 1, name: 'Find out what needs my attention' }),
  ).toBeVisible();
  // No approval needed: it runs to the end.
  await expect(page.getByTestId('plan-status')).toHaveText('Done');

  await page.goto('/activity');
  const task = page
    .getByTestId('task-item')
    .filter({ hasText: 'Find out what needs my attention' });
  await expect(task.getByTestId('task-status')).toHaveText('Completed');
  await expect(task).toContainText('Plan');
  await task.click();

  await expect(page).toHaveURL(/\/activity\/tasks\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole('heading', { name: 'Find out what needs my attention' }),
  ).toBeVisible();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  const history = page.getByTestId('task-event');
  await expect(history.first()).toContainText('Pending');
  await expect(
    page.getByText('Started without asking: every step only reads (your setting).'),
  ).toBeVisible();
  await expect(history.filter({ hasText: 'Step 3 · Review' }).last()).toContainText('Done');
  await expect(page.getByRole('heading', { name: 'Result' })).toBeVisible();

  await page.getByLabel('Priority').selectOption('high');
  await expect(page.getByLabel('Priority')).toHaveValue('high');
  await page.goto('/activity');
  await expect(task.getByTestId('task-priority')).toHaveText('High');
  await expect(page.getByRole('link', { name: 'Open the plan' })).toHaveCount(0);
});
