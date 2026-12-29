import { expect, type Page, test } from '@playwright/test';

/**
 * The orb and the world (Phase 10 · M60): a plan that waits for approval turns the orb to
 * "waiting"; the task opens as a space in the world, from the Activity space, and its page is
 * one step away. Once it is dealt with, the orb lets go. Mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let projectId: string;
let taskId: string;

/** The large orb in the world. */
const orb = () => page.locator('main [data-orb-state]').first();

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'World work' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  // The plan must wait for the owner.
  await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: false } });
  await page.request.post('/api/v1/briefing/seen', { headers });
});

test.afterAll(async () => {
  if (taskId) await page.request.post(`/api/v1/tasks/${taskId}/cancel`, { headers });
  await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: true } });
  await page.request.post('/api/v1/briefing/seen', { headers });
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
});

test('a plan that waits for approval turns the orb to waiting', async () => {
  await page.goto('/');
  await expect(page.getByTestId('spatial-home')).toBeVisible();
  await expect(orb()).not.toHaveAttribute('data-orb-state', 'waiting');

  taskId = (
    (await (
      await page.request.post('/api/v1/tasks', {
        headers,
        data: { projectId, description: 'Get the world ready for the launch' },
      })
    ).json()) as { task: { id: string } }
  ).task.id;
  await expect
    .poll(async () => {
      const res = (await (await page.request.get(`/api/v1/tasks/${taskId}`)).json()) as {
        task: { status: string };
      };
      return res.task.status;
    })
    .toBe('waiting_for_approval');

  await expect(orb()).toHaveAttribute('data-orb-state', 'waiting');
  await expect(page.getByTestId('orb-summary')).toContainText('Something is waiting for you.');
  // The orb in the menu says the same.
  await expect(page.locator('aside [data-orb-state]')).toHaveAttribute('data-orb-state', 'waiting');
});

test('the task opens as a space in the world, and its page from there', async () => {
  // The button in the middle flies to the Activity space.
  await page.getByRole('button', { name: '1 waiting for you' }).click();
  const tasks = page.getByTestId('world-tasks');
  await expect(tasks).toBeVisible();
  await tasks.getByRole('button', { name: /Get the world ready for the launch/ }).click();

  const space = page.locator('[data-place="space"][data-space="task"]');
  await expect(space).toBeVisible();
  await expect(
    space.getByRole('heading', { name: 'Get the world ready for the launch' }),
  ).toBeVisible();
  const detail = space.getByTestId('space-task');
  await expect(detail).toHaveAttribute('data-task', taskId);
  await expect(detail.getByTestId('task-status').first()).toHaveText('Waiting for you');
  await expect(detail).toContainText('World work');

  await detail.getByRole('link', { name: 'Open task' }).click();
  await expect(page).toHaveURL(new RegExp(`/activity/tasks/${taskId}$`));
});

test('all tasks open as a list in the world; dealt with, the orb lets go', async () => {
  await page.goto('/');
  await page.getByRole('button', { name: '1 waiting for you' }).click();
  await page.getByRole('button', { name: 'All tasks' }).click();
  const list = page
    .locator('[data-place="space"][data-space="task"]')
    .getByTestId('space-task-list');
  await expect(list).toBeVisible();
  await list.getByRole('button', { name: /Get the world ready for the launch/ }).click();
  await expect(page.getByTestId('space-task')).toHaveAttribute('data-task', taskId);

  await page.request.post(`/api/v1/tasks/${taskId}/cancel`, { headers });
  await expect(orb()).not.toHaveAttribute('data-orb-state', 'waiting');
  await expect(page.getByTestId('space-task').getByTestId('task-status').first()).toHaveText(
    'Cancelled',
  );
});
