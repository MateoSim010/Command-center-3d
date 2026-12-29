import { expect, test } from '@playwright/test';

/** Quiet hours (Phase 11 · M65): turned on and changed in Settings, in this time zone. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.use({ timezoneId: 'Europe/Amsterdam' });

test('turns on quiet hours and changes them', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });

  try {
    await page.goto('/settings');
    const card = page.getByTestId('quiet-hours');
    await card.getByLabel('Keep it quiet at set times').click();
    await expect(card.getByLabel('From')).toHaveValue('22:00');
    await expect(card.getByLabel('Until')).toHaveValue('07:00');
    await expect(card).toContainText('Time zone: Europe/Amsterdam');
    await card.getByLabel('From').fill('23:30');
    await expect
      .poll(
        async () =>
          (await (await page.request.get('/api/v1/notifications/quiet')).json()) as unknown,
      )
      .toEqual({ quiet: { from: '23:30', until: '07:00', timeZone: 'Europe/Amsterdam' } });

    // The same start and end is refused, in words.
    await card.getByLabel('Until').fill('23:30');
    await expect(card).toContainText('Quiet hours need a different start and end');

    await page.reload();
    await expect(card.getByLabel('From')).toHaveValue('23:30');
    await card.getByLabel('Keep it quiet at set times').click();
    await expect(card.getByLabel('From')).toHaveCount(0);
  } finally {
    await page.request.patch('/api/v1/notifications/quiet', { headers, data: { from: null } });
  }
});
