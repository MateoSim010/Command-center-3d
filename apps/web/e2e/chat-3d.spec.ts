import { expect, test } from '@playwright/test';

/** 3D explanations (Phase 7 · M44): a scene the reply describes, drawn by the app. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

// These test the chat page: the flat landing sends a message there (the world keeps it, M48).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
});

test('a reply shows a 3D scene with labels that can be turned and reset', async ({ page }) => {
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
  await page.getByLabel('Message', { exact: true }).fill('Give me a 3d reply');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });

  const viewer = reply.getByTestId('viewer-3d');
  await expect(viewer).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  await expect(viewer).toContainText('Table and lamp');
  await expect(viewer.getByText('Table top', { exact: true })).toBeVisible();
  await expect(viewer.getByText('Lamp', { exact: true })).toBeVisible();
  await expect(viewer.getByRole('img')).toHaveAttribute('aria-label', /Lamp \(sphere/);

  // Drag to turn: the labels move with the view; Reset brings them back.
  const label = viewer.getByText('Lamp', { exact: true });
  const before = await label.boundingBox();
  const canvas = viewer.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await label.boundingBox())!.x).not.toBeCloseTo(before!.x, 0);
  await viewer.getByRole('button', { name: 'Reset view' }).click();
  await expect.poll(async () => (await label.boundingBox())!.x).toBeCloseTo(before!.x, 0);
  await viewer.screenshot({ path: test.info().outputPath('scene.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  expect((await viewer.boundingBox())!.width).toBeLessThanOrEqual(390);
});
