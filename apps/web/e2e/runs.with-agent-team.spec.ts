import { expect, type Page, test } from '@playwright/test';

/**
 * The agent team (Phase 10 · M55): the new specialists are listed, and the owner pauses and
 * resumes an agent from its page.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

test('the team has Marketing, a Data analyst and a Personal assistant', async () => {
  await page.goto('/activity');
  const list = page.getByRole('list', { name: 'Agents' });
  await expect(list.getByText('Marketing', { exact: true })).toBeVisible();
  await expect(list.getByText('Data analyst', { exact: true })).toBeVisible();
  await expect(list.getByText('Personal assistant', { exact: true })).toBeVisible();
});

test('the owner pauses an agent and resumes it', async () => {
  await page.goto('/activity');
  await page
    .getByRole('list', { name: 'Agents' })
    .getByRole('link', { name: /Data analyst/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Data analyst' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByTestId('agent-paused')).toContainText('it starts no new work');

  await page.goto('/activity');
  const row = page
    .getByRole('list', { name: 'Agents' })
    .getByRole('link', { name: /Data analyst/ });
  await expect(row).toContainText('Paused');
  await row.click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByTestId('agent-paused')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
});
