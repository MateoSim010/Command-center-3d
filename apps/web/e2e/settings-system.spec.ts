import { expect, test } from '@playwright/test';

/** System health (Phase 6 · M38): checks with advice, and maintenance on request. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

test('shows the system checks and runs maintenance', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', {
    headers: { 'x-acc-request': '1' },
    data: { language: 'en' },
  });

  await page.goto('/settings');
  await page.getByRole('link', { name: 'Open', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/system$/);
  await expect(page.getByRole('heading', { name: 'System health' })).toBeVisible();
  const checks = page.getByRole('list', { name: 'Checks' });
  await expect(checks.locator('[data-check="database"]')).toHaveAttribute('data-status', 'ok');
  await expect(checks.locator('[data-check="database"]')).toContainText(/Answers in \d+ ms/);
  await expect(checks.locator('[data-check="disk"]')).toContainText(/free of/);
  await expect(checks.locator('[data-check="server"]')).toContainText('Version');
  await expect(page.getByTestId('system-overall')).toBeVisible();

  await page.getByRole('button', { name: 'Do it now' }).click();
  await expect(page.getByTestId('maintenance-last')).toContainText('Last done');

  await page.setViewportSize({ width: 390, height: 844 });
  // The phone layout comes in after the resize: wait for its tab bar, then measure.
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
});
