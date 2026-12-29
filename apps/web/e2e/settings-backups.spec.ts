import { expect, test } from '@playwright/test';

/**
 * Backups (Phase 6 · M37): back up now, see the restore checked, choose the schedule, download.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

test('backs up the database and shows the restore was checked', async ({ page }) => {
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
  const card = page.getByRole('region', { name: 'Backups' });
  await expect(card.getByText('No backups yet.')).toBeVisible();
  await expect(card.getByLabel('Automatic backup')).toHaveValue('daily');

  await card.getByRole('button', { name: 'Back up now' }).click();
  await expect(card.getByText('Restore checked')).toBeVisible({ timeout: 30_000 });
  const link = card.getByRole('link', { name: /^Download acc-backup-/ });
  await expect(link).toHaveAttribute(
    'href',
    /\/api\/v1\/backups\/acc-backup-\d{8}-\d{6}\.accbak\/download$/,
  );
  const href = (await link.getAttribute('href'))!;
  const file = await page.request.get(href);
  expect(file.status()).toBe(200);
  expect((await file.body()).subarray(0, 10).toString()).toBe('ACCBACKUP1');

  await card.getByLabel('Automatic backup').selectOption('weekly');
  await expect(card.getByLabel('Automatic backup')).toHaveValue('weekly');
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Backups' }).getByLabel('Automatic backup'),
  ).toHaveValue('weekly');
  await page
    .getByRole('region', { name: 'Backups' })
    .getByLabel('Automatic backup')
    .selectOption('daily');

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
