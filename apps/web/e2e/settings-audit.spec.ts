import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';

// Runs after providers-chat.spec.ts (files run in name order) as the same owner.
const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

// Serial and stateful: a retry would start from the state the failed run left behind.
test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
});
test.afterAll(async () => {
  await page.close();
});

const nav = () => page.getByRole('navigation');

test('switching to Dutch translates the app and is remembered', async () => {
  await nav().getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Nederlands' }).check({ force: true });
  await expect(page.getByRole('heading', { name: 'Instellingen', level: 1 })).toBeVisible();
  await expect(nav().getByRole('link', { name: 'Projecten' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');

  // Stored on the server: survives a reload with cleared local storage.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(nav().getByRole('link', { name: 'Instellingen' })).toBeVisible();
  await nav().getByRole('link', { name: 'Command Center' }).click();
  await expect(page.getByLabel('Bericht', { exact: true })).toHaveAttribute(
    'placeholder',
    'Waar werk je aan?',
  );
});

test('the light theme applies and persists', async () => {
  await nav().getByRole('link', { name: 'Instellingen' }).click();
  await page.getByRole('radio', { name: 'Licht' }).check({ force: true });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe('rgb(246, 247, 250)');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('the audit log lists and filters events', async () => {
  await page.getByRole('link', { name: 'Auditlogboek openen' }).click();
  await expect(page.getByRole('heading', { name: 'Auditlogboek' })).toBeVisible();
  const log = page.getByRole('table', { name: 'Auditlogboek' });
  await expect(log.locator('tr[data-action="settings.update"]').first()).toContainText(
    'Instellingen gewijzigd',
  );
  // The log is paged; a category shows its own events however many others came later.
  await page.getByLabel('Categorie').selectOption({ label: 'AI-verzoeken' });
  await expect(log.locator('tr[data-action="ai.request"]').first()).toContainText('model');

  await page.getByLabel('Categorie').selectOption({ label: 'Budgetten' });
  await expect(log.locator('tbody tr').first()).toHaveAttribute('data-action', /^budget\./);
  const actions = await log
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-action')));
  expect(actions.every((a) => a?.startsWith('budget.'))).toBe(true);

  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV downloaden' }).click();
  const file = await saving;
  expect(file.suggestedFilename()).toBe('audit-log.csv');
  const lines = (await readFile(await file.path(), 'utf8')).trim().split('\r\n');
  expect(lines[0]).toContain('Wanneer');
  expect(lines).toHaveLength(actions.length + 1);
});

test('switching to German translates the app and says what it does not cover', async () => {
  await page.getByRole('link', { name: '← Instellingen' }).click();
  await page.getByRole('radio', { name: 'Deutsch' }).check({ force: true });
  await expect(page.getByRole('heading', { name: 'Einstellungen', level: 1 })).toBeVisible();
  await expect(nav().getByRole('link', { name: 'Projekte' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByText(/^Gesprochene Befehle funktionieren auf/)).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(nav().getByRole('link', { name: 'Einstellungen' })).toBeVisible();
});

test('back to English and the dark theme', async () => {
  await page.getByRole('radio', { name: 'English' }).check({ force: true });
  await page.getByRole('radio', { name: 'Dark' }).check({ force: true });
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
