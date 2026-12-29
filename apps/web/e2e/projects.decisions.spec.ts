import { expect, type Page, test } from '@playwright/test';

/**
 * Decision Registry acceptance (Phase 5 · M32): record a decision with a rejected option, edit
 * it while proposed, approve it, then replace it; the history keeps every step.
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
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Web shop' } })
    ).json()) as { project: { id: string } }
  ).project.id;
});

test.afterAll(async () => {
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
});

test('a decision is proposed, edited, approved and replaced, with its history', async () => {
  await page.goto(`/projects/${projectId}`);
  await page.getByRole('button', { name: 'New decision' }).click();
  await page.getByLabel('Title').fill('Payments provider');
  await page.getByLabel('Decision', { exact: true }).fill('Use Mollie.');
  await page.getByLabel('Why', { exact: true }).fill('iDEAL and cards.');
  await page.getByRole('button', { name: 'Add an option' }).click();
  await page.getByLabel('Option', { exact: true }).fill('Stripe');
  await page.getByLabel('Why not').fill('Higher iDEAL fees.');
  await page.getByRole('button', { name: 'Propose' }).click();

  const item = page.getByTestId('decision-item').filter({ hasText: 'Payments provider' });
  await expect(item.getByTestId('decision-status')).toHaveText('Proposed');
  // It waits on the project overview too.
  await expect(page.getByText('Decision to make:')).toBeVisible();
  await item.click();

  await expect(page.getByText('Stripe — Higher iDEAL fees.')).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Decision', { exact: true }).fill('Use Mollie for iDEAL and cards.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Use Mollie for iDEAL and cards.')).toBeVisible();

  await page.getByLabel('Note (optional): why').fill('Fits the budget');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('decision-status')).toHaveText('Approved');
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(
    page.getByText(
      'An approved decision is not edited: replace it with a new decision, or deprecate it.',
    ),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Replace with a new decision' }).click();
  await page.getByLabel('Decision', { exact: true }).fill('Use Stripe after all.');
  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(page.getByText('Use Stripe after all.')).toBeVisible();
  await expect(page.getByTestId('decision-status')).toHaveText('Approved');

  await page.getByRole('link', { name: 'See the decision this one replaced' }).click();
  await expect(page.getByTestId('decision-status')).toHaveText('Superseded');
  const history = page.getByTestId('decision-history');
  await expect(history).toContainText('Created as Proposed');
  await expect(history).toContainText('Edited: Decision');
  await expect(history).toContainText('Now Approved');
  await expect(history).toContainText('“Fits the budget”');
  await expect(history).toContainText('Now Superseded');
});
