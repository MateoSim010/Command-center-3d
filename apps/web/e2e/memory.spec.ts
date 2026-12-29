import { expect, type Page, test } from '@playwright/test';

/**
 * Memory (Phase 10 · M57): the owner adds a memory, finds it, pins and changes it; keeps a
 * message from a chat; forgets everything. Memory can be turned off under Settings. Proposals
 * by agents are covered by the server test (memory.integration.test.ts).
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.post('/api/v1/memories/clear', { headers, data: { confirm: true } });
});

test.afterAll(async () => {
  await page.request.post('/api/v1/memories/clear', { headers, data: { confirm: true } });
  await page.request.patch('/api/v1/settings', { headers, data: { useMemory: true } });
  await page.close();
});

test('the owner adds, finds, pins, changes and deletes a memory', async () => {
  await page.goto('/memory');
  await expect(page.getByRole('heading', { name: 'Memory', level: 1 })).toBeVisible();
  await expect(page.getByText('Nothing remembered yet.')).toBeVisible();

  const form = page.getByRole('form', { name: 'Remember something' });
  await form.getByLabel('What should be remembered?').fill('The launch is on 1 March.');
  await form.getByLabel('Kind').selectOption('fact');
  await form.getByRole('button', { name: 'Remember' }).click();
  const items = page.getByTestId('memory-item');
  // The form empties itself once it is saved.
  await expect(items).toHaveCount(1);
  await expect(form.getByLabel('What should be remembered?')).toHaveValue('');
  await form.getByLabel('What should be remembered?').fill('Answer briefly.');
  await form.getByLabel('Kind').selectOption('preference');
  await form.getByLabel('Always send along').check();
  await form.getByRole('button', { name: 'Remember' }).click();

  await expect(items).toHaveCount(2);
  const pinned = items.filter({ hasText: 'Answer briefly.' });
  await expect(pinned).toContainText('pinned');
  await expect(pinned).toContainText('Everywhere');
  await expect(pinned).toContainText('added by you');

  await page.getByLabel('Search memories').fill('launch');
  await page.getByLabel('Search memories').press('Enter');
  await expect(items).toHaveCount(1);
  await page.getByLabel('Search memories').fill('');
  await expect(items).toHaveCount(2);

  const launch = items.filter({ hasText: 'The launch is on 1 March.' });
  await launch.getByRole('button', { name: 'Always send along' }).click();
  await expect(launch).toContainText('pinned');
  await launch.getByRole('button', { name: 'Change' }).click();
  // While editing, the text sits in the field: find the item by that field.
  const editing = items.filter({ has: page.getByRole('textbox') });
  await editing.getByLabel('What should be remembered?').fill('The launch moved to 8 March.');
  await editing.getByRole('button', { name: 'Save' }).click();
  await expect(items.filter({ hasText: 'The launch moved to 8 March.' })).toHaveCount(1);

  await pinned.getByRole('button', { name: 'Delete' }).click();
  await expect(items).toHaveCount(1);
});

test('a chat message can be remembered', async () => {
  const conv = (await (
    await page.request.post('/api/v1/conversations', { headers, data: { title: 'Notes' } })
  ).json()) as { conversation: { id: string } };
  await page.request.post(`/api/v1/conversations/${conv.conversation.id}/messages`, {
    headers,
    data: { content: 'My accountant is called Mila.' },
  });
  await page.goto(`/chats/${conv.conversation.id}`);
  await page.getByRole('button', { name: 'Remember this' }).first().click();
  await expect(page.getByText('Remembered.')).toBeVisible();

  await page.getByRole('status').getByRole('link', { name: 'Memory' }).click();
  await expect(page).toHaveURL(/\/memory$/);
  const kept = page.getByTestId('memory-item').filter({ hasText: 'My accountant is called Mila.' });
  await expect(kept).toContainText('From a conversation');
  await expect(kept.getByRole('link', { name: 'from a conversation' })).toBeVisible();
});

test('everything can be forgotten at once, after a second click', async () => {
  await page.request.post('/api/v1/memories', {
    headers,
    data: { text: 'One more thing to forget' },
  });
  await page.goto('/memory');
  await expect(page.getByTestId('memory-item')).not.toHaveCount(0);
  await page.getByRole('button', { name: 'Forget everything' }).click();
  await expect(page.getByText('Delete every memory? This cannot be undone.')).toBeVisible();
  await page.getByRole('button', { name: 'Yes, forget everything' }).click();
  await expect(page.getByText('Nothing remembered yet.')).toBeVisible();
});

test('memory can be turned off under Settings', async () => {
  await page.goto('/settings');
  const box = page.getByLabel('Use my memory in replies and tasks');
  await expect(box).toBeChecked();
  await box.click();
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
});
