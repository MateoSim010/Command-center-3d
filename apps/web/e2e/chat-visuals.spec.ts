import { expect, test } from '@playwright/test';

/** Diagrams and charts (Phase 7 · M43): drawn by the app from what a reply describes. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

// These test the chat page: the flat landing sends a message there (the world keeps it, M48).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
});

test('a reply draws a diagram and charts, with tooltips, a table view and a phone layout', async ({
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
  await page.getByLabel('Message', { exact: true }).fill('Give me a picture reply');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });

  const diagram = reply.getByTestId('md-diagram');
  await expect(diagram.locator('[data-node]')).toHaveCount(4);
  await expect(diagram.locator('[data-edge]')).toHaveCount(4);
  await expect(diagram).toContainText('valid');
  await expect(diagram.getByRole('img')).toHaveAttribute(
    'aria-label',
    /Check the email → Create the account \(valid\)/,
  );

  const charts = reply.getByTestId('md-chart');
  await expect(charts).toHaveCount(2);
  const bars = charts.nth(0);
  await expect(bars).toContainText('Sign-ups per channel');
  await expect(bars.locator('[data-bar]')).toHaveCount(3);
  await bars.getByRole('img').locator('rect[tabindex="0"]').first().hover();
  await expect(bars.getByTestId('chart-tooltip')).toContainText('42');
  await expect(bars.getByTestId('chart-tooltip')).toContainText('Website');

  const lines = charts.nth(1);
  await expect(lines.locator('[data-line]')).toHaveCount(2);
  await expect(lines).toContainText('2025');
  // Keyboard: the arrow keys walk the values.
  await lines.getByRole('img').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(lines.getByTestId('chart-tooltip')).toContainText('Mar');
  await expect(lines.getByTestId('chart-tooltip')).toContainText('no value');
  await lines.getByRole('button', { name: 'Show as table' }).click();
  const table = lines.getByTestId('chart-table');
  await expect(table.getByRole('row')).toHaveCount(5);
  await expect(table).toContainText('210');
  await lines.getByRole('button', { name: 'Show as chart' }).click();
  await expect(lines.locator('[data-line]')).toHaveCount(2);
  await diagram.scrollIntoViewIfNeeded();
  await diagram.screenshot({ path: test.info().outputPath('visuals-diagram.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  // The charts fit the phone; the diagram scrolls inside its own frame.
  const box = await bars.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(390);
  await diagram.scrollIntoViewIfNeeded();
  await diagram.screenshot({ path: test.info().outputPath('visuals-diagram-phone.png') });
});
