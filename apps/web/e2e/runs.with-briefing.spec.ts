import { expect, type Page, test } from '@playwright/test';

/**
 * Briefing and monitoring (Phase 10 · M59): work that finished while the owner was away shows
 * on the home page until they mark it seen (on this wide screen: in the world's Activity space,
 * with a button in the middle); the Live page shows each agent's day.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let projectId: string;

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
      await page.request.post('/api/v1/projects', {
        headers,
        data: { name: 'Briefing playground' },
      })
    ).json()) as { project: { id: string } }
  ).project.id;
  // Earlier specs did work too: start from now.
  await page.request.post('/api/v1/briefing/seen', { headers });
});

test.afterAll(async () => {
  await page.request.post('/api/v1/briefing/seen', { headers });
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
});

test('finished work shows on the home page until the owner marks it seen', async () => {
  const news = page.getByRole('button', { name: 'While you were away' });
  await page.goto('/');
  await expect(page.getByTestId('spatial-home')).toBeVisible();
  await expect(news).toHaveCount(0);

  const agents = (await (await page.request.get('/api/v1/agents')).json()) as {
    agents: { id: string; builtin: string | null }[];
  };
  const researcher = agents.agents.find((a) => a.builtin === 'researcher');
  const created = (await (
    await page.request.post('/api/v1/tasks', {
      headers,
      data: { projectId, description: 'Sum up the week for the briefing', agentId: researcher?.id },
    })
  ).json()) as { task: { id: string } };
  await expect
    .poll(async () => {
      const res = (await (await page.request.get(`/api/v1/tasks/${created.task.id}`)).json()) as {
        task: { status: string };
      };
      return res.task.status;
    })
    .toBe('completed');

  // The middle of the world says there is news; it flies to the Activity space.
  await news.click();
  const card = page.getByTestId('briefing');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'While you were away' })).toBeVisible();
  await expect(card.getByTestId('briefing-summary')).toContainText('1 done');
  await expect(card).toContainText('Agent runs: 1');
  const item = card.getByTestId('briefing-item').filter({ hasText: 'Sum up the week' });
  await expect(item).toContainText('Completed');

  await item.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/activity/tasks/${created.task.id}$`));

  await page.goto('/');
  await news.click();
  await page.getByTestId('briefing').getByRole('button', { name: 'Got it' }).click();
  await expect(page.getByTestId('briefing')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('spatial-home')).toBeVisible();
  await expect(news).toHaveCount(0);
  await expect(page.getByTestId('briefing')).toHaveCount(0);
});

test('the Live page shows what each agent did in the last day', async () => {
  await page.goto('/activity/live');
  const monitor = page.getByTestId('agent-monitor');
  await expect(monitor.getByRole('heading', { name: 'Agent monitor' })).toBeVisible();
  await expect(monitor.getByTestId('monitor-totals')).toContainText('Running: 0');
  const researcher = monitor.locator('[data-testid="monitor-agent"][data-agent="Researcher"]');
  await expect(researcher).toContainText('Idle');
  await expect(researcher.getByTestId('monitor-day')).toContainText(/Last 24 hours: [1-9]\d* runs/);
  await researcher.getByRole('link', { name: 'Researcher' }).click();
  await expect(page).toHaveURL(/\/activity\/agents\//);
});
