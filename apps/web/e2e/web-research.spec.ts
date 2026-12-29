import { expect, type Page, test } from '@playwright/test';

/**
 * Research acceptance (Phase 5 · M27): choose a search service, ask a question, and get a report
 * whose quotes are checked against the pages, with its sources and exports. The web is a local
 * stand-in (packages/ai/src/testing/serve-web.ts), the researcher the mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };
const WEB = 'http://127.0.0.1:3197';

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
  const created = (await (
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Bee study' } })
  ).json()) as { project: { id: string } };
  projectId = created.project.id;
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.delete('/api/v1/research/search-settings', { headers });
  if (projectId) {
    await page.request.patch(`/api/v1/projects/${projectId}`, {
      headers,
      data: { archived: true },
    });
  }
  await page.close();
});

test('research needs a search service first', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Research' }).click();
  await expect(page.getByRole('heading', { name: 'Research', level: 1 })).toBeVisible();
  await expect(page.getByText('Choose a search service below first.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start research' })).toBeDisabled();
  await expect(page.getByText('No research yet.')).toBeVisible();
});

test('a search service is tested before it is saved', async () => {
  await page.getByLabel('Service').selectOption('searxng');
  await page.getByLabel('SearXNG address').fill(WEB);
  await page.getByRole('button', { name: 'Test and save' }).click();
  await expect(page.getByTestId('search-service')).toContainText('SearXNG (your own)');
  await expect(page.getByTestId('search-service')).toContainText(WEB);
});

test('a question becomes a report with checked quotes and its sources', async () => {
  await page.getByLabel('Question').fill('Do food crops need bees?');
  await page.getByLabel('Kind of research').selectOption({ label: 'Scientific' });
  await page.getByLabel('Project', { exact: true }).selectOption({ label: 'Bee study' });
  await page.getByRole('button', { name: 'Start research' }).click();

  await expect(page).toHaveURL(/\/research\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Do food crops need bees?' })).toBeVisible();
  await expect(page.getByTestId('run-status')).toHaveText('Done');
  await expect(page.getByRole('heading', { name: 'Bees and food crops' })).toBeVisible();
  await expect(page.getByTestId('research-verified')).toHaveText(
    '1 of 2 quotes found in their source',
  );

  const findings = page.getByRole('list', { name: 'Findings' });
  await expect(
    findings.getByRole('listitem').filter({ hasText: 'Most leading' }).first(),
  ).toContainText('Quote found in the source');
  await expect(findings).toContainText('Quote not found in the source');
  await expect(page.getByText('Where sources disagree')).toBeVisible();
  await expect(page.getByText('How much yield is lost without bees?')).toBeVisible();

  const sources = page.getByRole('list', { name: 'Sources' });
  await expect(sources.getByTestId('research-source')).toHaveCount(2);
  await expect(sources.getByTestId('research-source').first()).toContainText(
    'Bees and pollination',
  );
  await expect(sources.getByTestId('research-source').first()).toContainText(
    'published 2025-03-01',
  );
  await expect(sources.getByTestId('research-source').first()).toContainText('Rated 4/5');

  const md = await page.request.get(
    `${page.url().replace(/\/research\//, '/api/v1/research/')}/export`,
  );
  expect(md.headers()['content-type']).toMatch(/text\/markdown/);
  expect(await md.text()).toContain('## Findings');
});

test('a report can be kept: saved as a note, or repeated on a schedule', async () => {
  // No vault in this project: the page says how to get one.
  await expect(
    page.getByText('Link a vault or folder to this project first (Projects).'),
  ).toBeVisible();
  await page.getByLabel('How often').selectOption('daily');
  await expect(page.getByTestId('research-next-run')).toContainText(
    /next run in (1 day|2[34] hours)/,
  );
  await page.getByRole('link', { name: 'All research' }).click();
  const monitors = page.getByRole('list', { name: 'Repeating research' });
  await expect(monitors).toContainText('Do food crops need bees?');
  await expect(monitors).toContainText('Every day');
  await monitors.getByRole('button', { name: 'Stop repeating' }).click();
  await expect(page.getByRole('list', { name: 'Repeating research' })).toHaveCount(0);
});

test('earlier research is listed, and the run is in Activity', async () => {
  await page.goto('/research');
  const list = page.getByRole('list', { name: 'Research' });
  await expect(list).toContainText('Bees and food crops');
  await expect(list).toContainText('1/2 quotes checked');
  await page.getByRole('navigation').getByRole('link', { name: 'Activity' }).click();
  await expect(page.getByRole('list', { name: 'Agents' })).toContainText('Web researcher');
});

test('on a phone the research page fits the screen', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/research');
  await expect(page.getByRole('heading', { name: 'Research', level: 1 })).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(390);
  await page.getByRole('list', { name: 'Research' }).getByRole('link').first().click();
  await expect(page.getByRole('list', { name: 'Sources' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });
});
