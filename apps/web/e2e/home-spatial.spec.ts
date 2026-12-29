import { expect, type Page, test } from '@playwright/test';

/**
 * The spatial Command Center (Phase 8 · M47): the orb in a world with a place in each
 * direction, reached with the compass, the arrow keys or by resting the pointer on an edge.
 * Narrow screens, and the setting, show the flat page.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
};

test('the Command Center is a world to look around in', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  const home = page.getByTestId('spatial-home');
  await expect(home).toHaveAttribute('data-view', 'center');
  const message = page.getByLabel('Message', { exact: true });
  await expect(message).toBeFocused();

  // The compass turns the view; the focus goes with it, and only that place can be used.
  const compass = page.getByRole('group', { name: 'Look around' });
  await compass.getByRole('button', { name: 'Activity' }).click();
  await expect(home).toHaveAttribute('data-view', 'right');
  await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeFocused();
  await expect(page.getByText('You are looking at: Activity')).toBeVisible();
  await expect(page.locator('[data-place="center"]')).toHaveAttribute('inert', '');
  await expect(page.locator('[data-place="right"]')).not.toHaveAttribute('inert', '');

  // Escape comes back, to the message box.
  await page.keyboard.press('Escape');
  await expect(home).toHaveAttribute('data-view', 'center');
  await expect(message).toBeFocused();

  // Typing never turns the world.
  await page.keyboard.press('ArrowUp');
  await expect(home).toHaveAttribute('data-view', 'center');

  // Outside the message box, the arrow keys look around.
  await page.getByRole('heading', { name: /Ada Owner/ }).click();
  await page.keyboard.press('ArrowUp');
  await expect(home).toHaveAttribute('data-view', 'top');
  const system = page.locator('[data-place="top"]');
  await expect(system).toContainText('Status');
  await expect(page.getByTestId('spatial-spend')).toContainText('this month');
  await page.keyboard.press('ArrowDown');
  await expect(home).toHaveAttribute('data-view', 'center');

  // Resting the pointer on the left edge looks left; moving away does not turn back.
  const box = (await home.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + 6, box.y + box.height / 2);
  await expect(home).toHaveAttribute('data-view', 'left', { timeout: 3000 });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(800);
  await expect(home).toHaveAttribute('data-view', 'left');

  // In every direction the place in view can be clicked: nothing of the turned world lies over it.
  const footers = {
    Places: 'All projects',
    Activity: 'Open the Activity Center',
    System: 'System details',
    Conversations: 'All conversations',
  };
  for (const [place, link] of Object.entries(footers)) {
    await compass.getByRole('button', { name: place }).click();
    await expect(page.getByText(`You are looking at: ${place}`)).toBeVisible();
    await page.getByRole('link', { name: link }).click({ trial: true });
  }
  await compass.getByRole('button', { name: 'Places' }).click();

  // A place opens its section.
  const places = page.locator('[data-place="left"]');
  await places.getByRole('link', { name: 'Workflows' }).click();
  await expect(page).toHaveURL(/\/workflows$/);
});

test('narrow screens and the setting show the flat page', async ({ page }) => {
  await signIn(page);

  // A phone: the flat page, nothing wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await expect(page.getByTestId('spatial-home')).toHaveCount(0);
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // A wide screen, with the flat page chosen for this device.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await expect(page.getByTestId('spatial-home')).toBeVisible();
  await page.goto('/settings');
  await page.getByText('Flat', { exact: true }).click();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await expect(page.getByTestId('spatial-home')).toHaveCount(0);
  await page.goto('/settings');
  await page.getByText('Spatial', { exact: true }).click();
  await page.goto('/');
  await expect(page.getByTestId('spatial-home')).toBeVisible();
});
