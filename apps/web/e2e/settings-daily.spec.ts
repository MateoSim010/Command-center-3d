import { expect, test } from '@playwright/test';

/** The daily briefing (Phase 11 · M64): turned on in Settings, at a time in this time zone. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.use({ timezoneId: 'Europe/Amsterdam' });

test('turns on the daily briefing at a chosen time, spoken or not', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });

  try {
    await page.goto('/settings');
    const card = page.getByTestId('daily-briefing');
    await expect(card.getByRole('heading', { name: 'Daily briefing' })).toBeVisible();
    await card.getByLabel('Send me a daily briefing').click();
    await expect(card.getByLabel('Send me a daily briefing')).toBeChecked();
    await expect(card.getByLabel('Time')).toHaveValue('08:00');
    await expect(card).toContainText('Time zone: Europe/Amsterdam');
    await card.getByLabel('Time').fill('07:30');
    await expect
      .poll(
        async () => (await (await page.request.get('/api/v1/briefing/daily')).json()) as unknown,
      )
      .toEqual({ daily: { time: '07:30', timeZone: 'Europe/Amsterdam', speak: true } });

    await card.getByLabel('Also say it out loud when the voice window runs').click();
    await expect(
      card.getByLabel('Also say it out loud when the voice window runs'),
    ).not.toBeChecked();
    await page.reload();
    await expect(page.getByTestId('daily-briefing').getByLabel('Time')).toHaveValue('07:30');
    await expect(
      page
        .getByTestId('daily-briefing')
        .getByLabel('Also say it out loud when the voice window runs'),
    ).not.toBeChecked();

    await page.getByTestId('daily-briefing').getByLabel('Send me a daily briefing').click();
    await expect(page.getByTestId('daily-briefing').getByLabel('Time')).toHaveCount(0);
  } finally {
    await page.request.patch('/api/v1/briefing/daily', {
      headers,
      data: { time: null, speak: true },
    });
  }
});
