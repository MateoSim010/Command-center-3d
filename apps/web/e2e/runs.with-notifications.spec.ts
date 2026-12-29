import { expect, type Page, test } from '@playwright/test';

/**
 * Notifications (Phase 10 · M58): a finished task lands in the inbox with an unread badge in the
 * menu; it is marked read, unread and deleted; what each kind does is chosen under Settings.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let projectId: string;

async function clearInbox() {
  const box = (await (await page.request.get('/api/v1/notifications?limit=200')).json()) as {
    notifications: { id: string }[];
  };
  for (const n of box.notifications) {
    await page.request.delete(`/api/v1/notifications/${n.id}`, { headers });
  }
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Inbox playground' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  await clearInbox();
});

test.afterAll(async () => {
  await clearInbox();
  await page.request.patch('/api/v1/notifications/settings', {
    headers,
    data: { task_completed: 'inbox' },
  });
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
});

test('a finished task lands in the inbox and can be read, unread and deleted', async () => {
  const agents = (await (await page.request.get('/api/v1/agents')).json()) as {
    agents: { id: string; builtin: string | null }[];
  };
  const researcher = agents.agents.find((a) => a.builtin === 'researcher');
  await page.request.post('/api/v1/tasks', {
    headers,
    data: { projectId, description: 'Sum up the week', agentId: researcher?.id },
  });

  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
  const item = page.getByTestId('notification-item').filter({ hasText: 'Done: Sum up the week' });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('data-read', 'false');
  await expect(item).toContainText('Normal');
  // The menu shows how many are unread.
  await expect(page.getByRole('link', { name: 'Notifications 1 unread' })).toBeVisible();

  await item.getByRole('button', { name: 'Mark as read' }).click();
  await expect(item).toHaveAttribute('data-read', 'true');
  await expect(page.getByRole('link', { name: 'Notifications 1 unread' })).toHaveCount(0);

  await page.getByLabel('Only unread').check();
  await expect(page.getByText('Nothing unread.')).toBeVisible();
  await page.getByLabel('Only unread').uncheck();

  await item.getByRole('button', { name: 'Mark as unread' }).click();
  await expect(item).toHaveAttribute('data-read', 'false');
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(item).toHaveAttribute('data-read', 'true');

  await item.getByRole('button', { name: 'Delete notification' }).click();
  await expect(page.getByText('No notifications yet.')).toBeVisible();
});

test('a plan that waits is declined straight from its notification (M63)', async () => {
  await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: false } });
  try {
    const created = (await (
      await page.request.post('/api/v1/tasks', {
        headers,
        data: { projectId, description: 'Plan the launch' },
      })
    ).json()) as { task: { id: string } };

    await page.goto('/notifications');
    const item = page
      .getByTestId('notification-item')
      .filter({ hasText: 'Waiting for you: Plan the launch' });
    await expect(item).toBeVisible({ timeout: 15_000 });
    const buttons = item.getByTestId('notification-actions');
    await expect(buttons.getByRole('button', { name: 'Approve' })).toBeVisible();
    await buttons.getByRole('button', { name: 'Decline' }).click();
    await expect(item).toHaveAttribute('data-read', 'true');
    await expect(item.getByTestId('notification-actions')).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (
            (await (await page.request.get(`/api/v1/tasks/${created.task.id}`)).json()) as {
              task: { status: string };
            }
          ).task.status,
      )
      .toBe('cancelled');
  } finally {
    await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: true } });
    await clearInbox();
  }
});

test('what each kind does is chosen under Settings', async () => {
  await page.goto('/notifications');
  await page.getByRole('link', { name: 'Choose what you get' }).click();
  await expect(page).toHaveURL(/\/settings#notifications$/);
  const done = page.getByLabel('Tasks that are done');
  await expect(done).toHaveValue('inbox');
  await expect(page.getByLabel('Plans and changes waiting for your approval')).toHaveValue('alert');
  await done.selectOption('off');
  await expect(done).toHaveValue('off');
  await page.reload();
  await expect(page.getByLabel('Tasks that are done')).toHaveValue('off');
});
