import { expect, type Page, test } from '@playwright/test';

/**
 * Background work (Phase 10 · M56): a new task from the Activity Center, with its budget, time
 * limit and tries on its page; a task with a cron line becomes a schedule that can be turned
 * off and deleted. Mock Anthropic API.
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
    await page.request.post('/api/v1/projects', {
      headers,
      data: { name: 'Background playground' },
    })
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

test('a new task for one agent runs and shows its limits and tries', async () => {
  await page.goto('/activity');
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('What should be done?').fill('Sum up the week');
  await form.getByLabel('Project of the task').selectOption({ label: 'Background playground' });
  await form.getByLabel('Who does it').selectOption({ label: 'Researcher' });
  await form.getByLabel('Priority').selectOption('high');
  await form.getByLabel('Budget (USD)').fill('2');
  await form.getByRole('button', { name: 'Add task' }).click();

  await expect(page).toHaveURL(/\/activity\/tasks\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Sum up the week' })).toBeVisible();
  await expect(page.getByTestId('task-status')).toHaveText('Completed');
  await expect(page.getByTestId('task-tries')).toHaveText('Try 1 of 3');
  await expect(page.getByText(/ of \$2\.00$/)).toBeVisible();
  await expect(page.getByText('120 minutes')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the run' })).toBeVisible();
});

test('a task with a cron line becomes a schedule', async () => {
  await page.goto('/activity');
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('What should be done?').fill('Morning summary');
  await form.getByLabel('Project of the task').selectOption({ label: 'Background playground' });
  await form.getByLabel('Repeat (cron, optional)').fill('0 7 * * 1-5');
  await expect(form.getByLabel('Time limit (minutes)')).toBeDisabled();
  await form.getByRole('button', { name: 'Save schedule' }).click();
  await expect(form.getByText('Schedule saved.')).toBeVisible();

  const item = page.getByTestId('schedule-item').filter({ hasText: 'Morning summary' });
  await expect(item).toContainText('0 7 * * 1-5');
  await expect(item).toContainText('A plan (the orchestrator chooses)');
  await expect(item).toContainText('next:');

  // The box follows the stored schedule, so it changes once the server has it.
  await item.getByLabel('On').click();
  await expect(item).toContainText('off');
  await expect(item.getByLabel('On')).not.toBeChecked();

  await item.getByRole('button', { name: 'Delete the schedule Morning summary' }).click();
  await expect(item).toHaveCount(0);
});

test('a wrong cron line is refused', async () => {
  await page.goto('/activity');
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('What should be done?').fill('Never');
  await form.getByLabel('Repeat (cron, optional)').fill('every morning');
  await form.getByRole('button', { name: 'Save schedule' }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('schedule-item')).toHaveCount(0);
});
