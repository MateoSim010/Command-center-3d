import { expect, test } from '@playwright/test';

/** API tokens (Phase 6 · M40): made in Settings, shown once, used by a script, removed. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

test('creates a token, uses it from outside the browser, and removes it', async ({
  page,
  playwright,
}) => {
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
  const card = page.getByRole('region', { name: 'API tokens' });
  await card.getByLabel('Name').fill('Nightly report');
  await expect(card.getByLabel('May')).toHaveValue('read');
  await card.getByRole('button', { name: 'Create token' }).click();
  const secret = (await card.getByTestId('token-secret').textContent())!;
  expect(secret).toMatch(/^acc_pat_/);

  // A script without the browser's cookie.
  const script = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:5174' });
  const auth = { authorization: `Bearer ${secret}`, 'x-acc-request': '1' };
  expect((await script.get('/api/v1/projects', { headers: auth })).status()).toBe(200);
  const write = await script.post('/api/v1/projects', { headers: auth, data: { name: 'No' } });
  expect(write.status()).toBe(403);

  await card.getByRole('button', { name: 'Done' }).click();
  await expect(card.getByTestId('token-secret')).toHaveCount(0);
  await page.reload();
  const item = page.getByRole('list', { name: 'API tokens' }).getByRole('listitem');
  await expect(item).toContainText('Nightly report');
  await expect(item).toContainText(/used/);
  await expect(page.getByText(secret)).toHaveCount(0);

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Remove Nightly report' }).click();
  await expect(page.getByRole('list', { name: 'API tokens' })).toHaveCount(0);
  expect((await script.get('/api/v1/projects', { headers: auth })).status()).toBe(401);
  await script.dispose();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
});
