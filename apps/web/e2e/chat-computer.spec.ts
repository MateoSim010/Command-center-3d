import { expect, test } from '@playwright/test';

/**
 * Quick actions on the computer (Phase 9 · M51): a reply that asks for them runs them at once;
 * when no computer is on, it says how to fix that, and Run tries again.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
});

test('a reply opens an app and a website on the computer, or says why it cannot', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });

  // No computer is connected in this test: the actions run at once and say what to do.
  const calls: { source: string | null; body: unknown }[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/pc/act')) {
      calls.push({ source: new URL(r.url()).searchParams.get('source'), body: r.postDataJSON() });
    }
  });
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill('Give me a computer reply');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });
  const box = reply.getByRole('group', { name: 'On your computer' });
  await expect(box).toContainText('Open Spotify');
  await expect(box).toContainText('Open nos.nl');
  await expect(box.getByRole('note')).toContainText('No computer is online');
  await expect(box.getByRole('note')).toContainText('pnpm agent start');
  // It stopped at the first failure.
  expect(calls).toEqual([{ source: 'chat', body: { action: 'open_app', target: 'Spotify' } }]);
  // The block itself is not shown as code.
  await expect(reply).not.toContainText('"action"');

  // With the computer on (answered here by the test), Try again runs both.
  await page.route('**/api/v1/pc/act**', (route) =>
    route.fulfill({
      json: {
        result: { done: 'Opened' },
        device: { id: '00000000-0000-4000-8000-000000000001', name: 'Desk PC' },
      },
    }),
  );
  await box.getByRole('button', { name: 'Try again' }).click();
  await expect(box.getByText('Done on Desk PC')).toHaveCount(2);
  await expect(box.getByRole('button')).toHaveCount(0);
  expect(calls.slice(1).map((c) => c.source)).toEqual(['button', 'button']);

  // Opened again later, the reply does not run by itself: it waits for Run.
  calls.length = 0;
  await page.reload();
  const again = page.getByRole('group', { name: 'On your computer' });
  await expect(again.getByRole('button', { name: 'Run' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(calls).toEqual([]);
});
