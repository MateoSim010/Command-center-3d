import { expect, test } from '@playwright/test';

/** Rich replies (Phase 7 · M42): Markdown tables, coloured code and choice buttons in the chat. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

// These test the chat page: the flat landing sends a message there (the world keeps it, M48).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
});

test('a reply shows a table, code and choices; a choice is sent as the next message', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  await page.goto('/');

  await page.getByLabel('Message', { exact: true }).fill('Give me a rich reply');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chats\//);
  const messages = page.getByRole('list', { name: 'Messages' });
  const reply = messages.locator('[data-role="assistant"]').first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });

  await expect(reply.getByRole('heading', { name: 'Two options' })).toBeVisible();
  const table = reply.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Database' })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'PostgreSQL' })).toBeVisible();
  await expect(table.locator('strong')).toHaveText('many');
  const code = reply.getByTestId('md-code');
  await expect(code).toContainText('sql');
  await expect(code.locator('.hl-keyword').first()).toHaveText('select');
  await expect(code.locator('.hl-comment')).toHaveText('-- all');
  // The raw block markers never show.
  await expect(reply).not.toContainText('```');

  const choices = reply.getByRole('group', { name: 'Which one do you want?' });
  await expect(choices.getByRole('button')).toHaveCount(2);

  // Fits a phone: the wide parts scroll inside themselves, not the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);

  await choices.getByRole('button', { name: 'SQLite' }).click();
  await expect(messages.locator('[data-role="user"]').last()).toHaveText('SQLite');
  await expect(messages.locator('[data-role="assistant"]').last()).toContainText(
    'Mock reply to: SQLite',
    { timeout: 15_000 },
  );
  // The older reply's buttons are now only a record.
  await expect(choices.getByRole('button', { name: 'PostgreSQL' })).toBeDisabled();
});
