import { expect, test } from '@playwright/test';

/**
 * Spaces (Phase 8 · M48): a conversation stays in the world, and a reply can fly the owner
 * into a space behind the orb (here spending, and an explanation in windows), and back.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test('a reply takes the owner into a space and back', async ({ page }) => {
  // Several flights through the world, each with its own animation.
  test.setTimeout(60_000);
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
  await page.goto('/');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  const home = page.getByTestId('spatial-home');
  const message = page.getByLabel('Message', { exact: true });

  // The question stays in the world; the reply flies the owner into its space.
  await message.fill('Show me the spending space');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/$/);
  const talk = page.getByTestId('world-conversation');
  await expect(talk).toContainText('Show me the spending space');
  await expect(home).toHaveAttribute('data-view', 'space', { timeout: 15_000 });
  await expect(home).toHaveAttribute('data-space', 'analytics');
  const space = page.locator('[data-place="space"]');
  await expect(page.getByRole('heading', { name: 'Spending this month' })).toBeFocused();
  await expect(space.getByTestId('space-analytics')).toContainText('Spent this month');
  await expect(space).toContainText('Here is what you spent this month.');
  await expect(page.locator('[data-place="center"]')).toHaveAttribute('inert', '');
  await expect(page.getByText('You are looking at: Space · Spending and use')).toBeVisible();
  // Nothing of the world lies over the space.
  await space.getByRole('button', { name: /Back/ }).click({ trial: true });

  // Escape flies back, to the message box; the reply keeps a way back in.
  await page.keyboard.press('Escape');
  await expect(home).toHaveAttribute('data-view', 'center');
  await expect(page.getByLabel('Message', { exact: true })).toBeFocused();
  await talk.getByRole('button', { name: 'Show me: Spending this month' }).click();
  await expect(home).toHaveAttribute('data-view', 'space');
  await space.getByRole('button', { name: /Back/ }).click();
  await expect(home).toHaveAttribute('data-view', 'center');

  // In the chat, the same reply links to the page that holds it.
  await talk.getByRole('link', { name: 'Open as conversation' }).click();
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.getByRole('link', { name: 'Open: Spending this month' })).toHaveAttribute(
    'href',
    '/settings',
  );

  // Coming back, the world still holds the conversation, without flying off again.
  await page.goto('/');
  await expect(page.getByTestId('world-conversation')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(home).toHaveAttribute('data-view', 'center');

  // A new conversation; an explanation in windows, stepped through with the arrow keys.
  await page.getByRole('button', { name: 'New conversation' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.getByLabel('Message', { exact: true }).fill('Please explain space');
  await page.keyboard.press('Enter');
  await expect(home).toHaveAttribute('data-space', 'explain', { timeout: 15_000 });
  // Every part has its own window, all in view.
  const steps = space.getByTestId('space-windows');
  await expect(space.getByTestId('explain-window')).toHaveCount(3);
  await expect(steps).toContainText('You type or say a question.');
  await expect(space.getByTestId('space-step')).toHaveText('Window 1 of 3');
  await page.keyboard.press('ArrowRight');
  await expect(space.getByTestId('space-step')).toHaveText('Window 2 of 3');
  await expect(steps).toContainText('within your budget');
  await space.getByRole('button', { name: 'Next' }).click();
  await expect(steps).toContainText('Nothing goes out without you.');
  await expect(space.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('space-explain.png') });
  // The compass's centre also flies back.
  await page
    .getByRole('group', { name: 'Look around' })
    .getByRole('button', { name: 'Back to the centre' })
    .click();
  await expect(home).toHaveAttribute('data-view', 'center');

  // An explanation with a 3D model opens by itself, without a space block (TDR 0071).
  await page.getByRole('button', { name: 'New conversation' }).click();
  await page.getByLabel('Message', { exact: true }).fill('Show me how a car works');
  await page.keyboard.press('Enter');
  await expect(home).toHaveAttribute('data-space', 'explain', { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'A car', exact: true })).toBeFocused();
  await expect(space.getByTestId('explain-window')).toHaveCount(3);
  await expect(space.getByTestId('explain-picture').getByTestId('viewer-3d')).toBeVisible();
  const second = space.getByRole('region', { name: 'From fuel to movement' });
  await second.click();
  await expect(second).toHaveAttribute('aria-current', 'step');
  await page.waitForTimeout(2200);
  await page.screenshot({ path: test.info().outputPath('space-car.png') });
  // A choice made in the space is answered at the centre, and opens its own space.
  await space.getByRole('button', { name: 'Tell me about spending space' }).click();
  await expect(home).toHaveAttribute('data-space', 'analytics', { timeout: 15_000 });
});
