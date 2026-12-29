import { expect, type Page, test } from '@playwright/test';

/**
 * Orchestrator acceptance (Phase 3 · M14): give a goal, review and edit the drafted plan, approve
 * it and follow its steps: two in parallel, then one that builds on both. The mock Anthropic API
 * proposes the plan and answers the steps (see packages/ai/src/testing/serve.ts).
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
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Plan playground' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
  // This spec follows the approval of a draft; plans that start by themselves: runs.with-tasks.
  await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: false } });
});

test.afterAll(async () => {
  await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: true } });
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  if (projectId) {
    await page.request.patch(`/api/v1/projects/${projectId}`, {
      headers,
      data: { archived: true },
    });
  }
  await page.close();
});

test('the orchestrator drafts a plan that waits for approval', async () => {
  await page.goto('/activity');
  await page.getByLabel('In project').selectOption({ label: 'Plan playground' });
  await page.getByLabel('Goal').fill('Get ready for the launch');
  await page.getByRole('button', { name: 'Make a plan' }).click();

  await expect(page).toHaveURL(/\/activity\/plans\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('plan-status')).toHaveText('Awaiting approval');
  await expect(
    page.getByText('Look at the notes and the code at the same time, then review both.'),
  ).toBeVisible();
  const steps = page.getByTestId('plan-step-edit');
  await expect(steps).toHaveCount(3);
  await expect(page.getByLabel('Title of step 1')).toHaveValue('Research the notes');
  // Nothing ran yet.
  const { runs } = (await (await page.request.get('/api/v1/runs')).json()) as {
    runs: { projectId: string | null }[];
  };
  expect(runs.filter((r) => r.projectId === projectId)).toHaveLength(0);
});

test('the owner edits the plan, approves it and follows the steps', async () => {
  await page.getByLabel('Title of step 3').fill('Review everything');
  await page.getByRole('button', { name: 'Approve and start' }).click();

  await expect(page.getByTestId('plan-status')).toHaveText('Done');
  const steps = page.getByTestId('plan-step');
  await expect(steps).toHaveCount(3);
  await expect(steps.getByTestId('step-status')).toHaveText(['Done', 'Done', 'Done']);
  await expect(steps.nth(2)).toContainText('Review everything');
  await expect(steps.nth(2)).toContainText('after step 1, 2');

  await steps
    .nth(2)
    .getByRole('link', { name: /Open run/ })
    .click();
  await expect(page).toHaveURL(/\/activity\/runs\//);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Results of earlier steps');
});

test('the plan is listed in the Activity Center', async () => {
  await page.getByRole('link', { name: 'Activity' }).first().click();
  const item = page.getByTestId('plan-item').filter({ hasText: 'Get ready for the launch' });
  await expect(item).toBeVisible();
  await expect(item.getByTestId('plan-status')).toHaveText('Done');
});
