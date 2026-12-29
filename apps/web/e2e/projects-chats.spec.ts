import { expect, type Page, test } from '@playwright/test';

// Depends on the owner account created by auth-shell.spec.ts (files run in name order).
const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };

// Serial and stateful: a retry would start from the state the failed run left behind.
test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  // The flat landing sends the first message to the chat page (the world keeps it, M48).
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
});
test.afterAll(async () => {
  await page.close();
});

test('Command Center starts an inbox conversation from the first message', async () => {
  await page
    .getByLabel('Message', { exact: true })
    .fill('Draft a launch checklist for the new website');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chats\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole('heading', { name: 'Draft a launch checklist for the new website' }),
  ).toBeVisible();
  await expect(page.getByRole('list', { name: 'Messages' })).toContainText('launch checklist');
  await expect(page.getByLabel('Project')).toHaveValue('');
});

test('create a project with a workstream and a conversation in it', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill('Website relaunch');
  await page.getByLabel('Description (optional)').fill('Ship the new marketing site');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Website relaunch' })).toBeVisible();

  await page.getByLabel('New workstream').fill('Frontend');
  await page.getByRole('button', { name: 'Add workstream' }).click();
  await page.getByRole('button', { name: 'Frontend' }).click();
  await page.getByRole('button', { name: 'New conversation' }).click();

  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.getByLabel('Workstream', { exact: true })).toHaveValue(/[0-9a-f-]{36}/);
  await page.getByLabel('Message', { exact: true }).fill('Which CSS approach should we use?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('list', { name: 'Messages' })).toContainText('CSS approach');
});

test('move the inbox conversation into the project, and history survives reload', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Chats' }).click();
  await page.getByRole('tab', { name: 'Inbox' }).click();
  await page.getByRole('link', { name: /launch checklist/ }).click();
  await page.getByLabel('Project').selectOption({ label: 'Website relaunch' });
  await expect(page.getByLabel('Workstream', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Project')).not.toHaveValue('');
  await expect(page.getByRole('list', { name: 'Messages' })).toContainText('launch checklist');

  await page.goto('/projects');
  await expect(page.getByText('2 conversations')).toBeVisible();
});

test('search projects and conversations by name', async () => {
  const search = page.getByRole('searchbox', { name: 'Search projects' });
  await search.fill('MARKETING site');
  await expect(page.getByRole('link', { name: /Website relaunch/ })).toBeVisible();
  await search.fill('zzz');
  await expect(page.getByText('No projects match your search.')).toBeVisible();

  await page.goto('/chats');
  const chats = page.getByRole('list', { name: 'Conversations' });
  await page.getByRole('searchbox', { name: 'Search conversations' }).fill('LAUNCH');
  await expect(chats.getByRole('link')).toHaveCount(1);
  await expect(chats).toContainText('launch checklist');
  await page.goto('/projects');
});

test('archive and restore a project', async () => {
  await page.getByRole('link', { name: /Website relaunch/ }).click();
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByText('Archived', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New conversation' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('button', { name: 'New conversation' })).toBeVisible();
});
