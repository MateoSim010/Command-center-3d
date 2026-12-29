import { expect, type Page, test } from '@playwright/test';

const owner = {
  name: 'Ada Owner',
  email: 'ada@example.com',
  password: 'a long and memorable passphrase',
};

// Runs in order on one browser page: setup → shell → sign out → sign in → persistence.
// Serial and stateful: a retry would start from the state the failed run left behind.
test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
});
test.afterAll(async () => {
  await page.close();
});

test('first run shows setup and creates the owner account', async () => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel('Name').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByLabel('Confirm password').fill(owner.password);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: new RegExp(`, ${owner.name}$`) })).toBeVisible();
  await expect(page.getByTestId('health-indicator')).toHaveAttribute('data-status', 'ok');
});

test('shell navigation shows the sections', async () => {
  await page.goto('/');
  const nav = page.getByRole('navigation');
  await nav.getByRole('link', { name: /Workflows/ }).click();
  await expect(page).toHaveURL(/\/workflows$/);
  await expect(page.getByRole('heading', { name: 'Workflows', exact: true })).toBeVisible();
  await expect(page.getByText('No workflows yet.')).toBeVisible();

  await nav.getByRole('link', { name: /Integrations/ }).click();
  await expect(page.getByRole('heading', { name: 'Integrations', exact: true })).toBeVisible();
  await expect(page.getByText('Not built yet').first()).toBeVisible();

  await nav.getByRole('link', { name: /Settings/ }).click();
  await expect(page.getByTestId('status-database')).toContainText('OK');
  await expect(page.getByText(owner.email).first()).toBeVisible();
});

test('the browser tab names the page, and the keyboard can skip the menu', async () => {
  await page.goto('/projects');
  await expect(page).toHaveTitle('Projects · AI Command Center');
  await page.getByRole('navigation').getByRole('link', { name: 'Chats' }).click();
  await expect(page).toHaveTitle('Chats · AI Command Center');

  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await page.keyboard.press('Tab');
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
});

test('the arrow keys move between tabs', async () => {
  await page.goto('/chats');
  await page.getByRole('tab', { name: 'All' }).focus();
  await page.keyboard.press('ArrowRight');
  const inbox = page.getByRole('tab', { name: 'Inbox' });
  await expect(inbox).toBeFocused();
  await expect(inbox).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Inbox' })).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Archived' })).toBeFocused();
});

test('sign out, wrong password, sign in, and session survives reload', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Setup is closed once an account exists.
  await page.goto('/setup');
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill('not the right password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect');

  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(owner.name) })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: new RegExp(owner.name) })).toBeVisible();
});

test('on a phone: tab bar, menu with every section, nothing wider than the screen', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const tabs = page.getByTestId('mobile-tabs');
  await expect(tabs).toBeVisible();
  await tabs.getByRole('link', { name: 'Projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);

  await page.getByTestId('mobile-menu-button').click();
  const menu = page.getByRole('dialog', { name: 'Main navigation' });
  // The keyboard focus stays in the menu, and goes back to its button afterwards.
  const close = menu.locator('#mobile-menu').getByRole('button', { name: 'Close menu' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menu.getByRole('button', { name: 'Sign out' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.getByTestId('mobile-menu-button')).toBeFocused();

  await page.getByTestId('mobile-menu-button').click();
  await menu.getByRole('link', { name: /Settings/ }).click();
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole('heading', { name: 'Notifications and app (this device)' }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('mobile-tabs')).toHaveCount(0);
});
