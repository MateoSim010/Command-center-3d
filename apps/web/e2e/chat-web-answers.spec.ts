import { expect, test } from '@playwright/test';

/**
 * Web answers (Phase 7 · M46): with a search service, the assistant looks things up on the web
 * when a question needs it, or when the owner asks, and lists its sources. The web is the local
 * stand-in (packages/ai/src/testing/serve-web.ts), the model the mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };
const WEB = 'http://127.0.0.1:3197';

test('a question that needs the web is answered from it, with sources', async ({ page }) => {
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
  const conv = async () =>
    (
      (await (await page.request.post('/api/v1/conversations', { headers, data: {} })).json()) as {
        conversation: { id: string };
      }
    ).conversation.id;

  // Without a search service there is no web option.
  await page.request.delete('/api/v1/research/search-settings', { headers });
  await page.goto(`/chats/${await conv()}`);
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Search the web')).toHaveCount(0);

  expect(
    (
      await page.request.put('/api/v1/research/search-settings', {
        headers,
        data: { provider: 'searxng', baseUrl: WEB },
      })
    ).status(),
  ).toBe(200);

  try {
    // The model asks for a search by itself.
    await page.goto(`/chats/${await conv()}`);
    await page.getByLabel('Message', { exact: true }).fill('Do food crops need bees? web reply');
    await page.keyboard.press('Enter');
    const messages = page.getByRole('list', { name: 'Messages' });
    const reply = messages.locator('[data-role="assistant"]').first();
    await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });
    await expect(reply).toContainText('Most leading food crops depend on animal pollinators');
    await expect(reply).not.toContainText('```web');
    await expect(reply).toContainText('🔎 bees food crops');
    const source = reply.getByRole('link', { name: 'Bees and pollination' });
    await expect(source).toHaveAttribute('href', `${WEB}/pages/bees`);
    await expect(source).toHaveAttribute('target', '_blank');

    // The owner asks for the web for one message; the option resets after sending.
    await page.goto(`/chats/${await conv()}`);
    const option = page.getByLabel('Search the web');
    await option.check();
    await page.getByLabel('Message', { exact: true }).fill('When does the bee museum open?');
    await page.keyboard.press('Enter');
    const second = messages.locator('[data-role="assistant"]').first();
    await expect(second).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });
    await expect(second).toContainText('🔎 When does the bee museum open?');
    await expect(option).not.toBeChecked();

    // It is in the audit log, under AI.
    await page.goto('/settings/audit');
    await expect(
      page.getByRole('table', { name: 'Audit log' }).locator('tr[data-action="ai.web_answer"]'),
    ).toHaveCount(2);

    // Phone width.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goBack();
    await expect(page.getByTestId('mobile-tabs')).toBeVisible();
    await expect(second).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('phone.png'), fullPage: true });
  } finally {
    await page.request.delete('/api/v1/research/search-settings', { headers });
  }
});
