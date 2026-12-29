import { expect, type Page, test } from '@playwright/test';

/**
 * AI orb identity acceptance (Phase 5 · M34): the orb follows what the AI does. A running
 * agent turns it to executing with a satellite, a run that just finished shows as completed,
 * and the simple orb is used with reduced motion or when chosen in Settings. Mock Claude.
 * On this wide screen the Command Center is the spatial world (M47), with the dust orb: drawn
 * still instead of as the simple CSS orb.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let projectId: string;
let agentId: string;

const signIn = async (p: Page) => {
  await p.goto('/login');
  await p.getByLabel('Email').fill(owner.email);
  await p.getByLabel('Password', { exact: true }).fill(owner.password);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await expect(p.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
};
const startRun = async (task: string) =>
  (
    (await (
      await page.request.post(`/api/v1/agents/${agentId}/runs`, {
        headers,
        data: { projectId, task },
      })
    ).json()) as { run: { id: string } }
  ).run.id;
/** The large orb on the Command Center. */
const orb = () => page.locator('main [data-orb-state]').first();

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await signIn(page);
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  projectId = (
    (await (
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Orb work' } })
    ).json()) as { project: { id: string } }
  ).project.id;
  const { agents } = (await (await page.request.get('/api/v1/agents')).json()) as {
    agents: { id: string; name: string }[];
  };
  agentId = agents.find((a) => a.name === 'Researcher')!.id;
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
});

test('the orb shows work in progress, then that it finished', async () => {
  await page.goto('/');
  await expect(orb()).toHaveAttribute('data-orb-state', 'idle');

  const long = await startRun('A long look through everything');
  await expect(orb()).toHaveAttribute('data-orb-state', 'executing');
  await expect(page.locator('[data-satellite="running"]')).toHaveCount(1);
  await expect(page.getByTestId('orb-summary')).toContainText('1 running');
  // The header orb follows too.
  await expect(page.locator('aside [data-orb-state]')).toHaveAttribute(
    'data-orb-state',
    'executing',
  );

  await page.request.post(`/api/v1/runs/${long}/stop`, { headers });
  await expect(page.locator('[data-satellite]')).toHaveCount(0);

  await startRun('Which folders does this project use?');
  await expect(orb()).toHaveAttribute('data-orb-state', 'completed', { timeout: 10_000 });
  // The moment passes on its own.
  await expect(orb()).toHaveAttribute('data-orb-state', 'idle', { timeout: 10_000 });
});

test('the simple orb is used when chosen on this device', async () => {
  await page.goto('/settings');
  await page.getByText('Simple', { exact: true }).click();
  await page.goto('/');
  await expect(orb()).toHaveAttribute('data-renderer', 'still');
  // The header orb is the simple CSS orb.
  await expect(page.locator('aside [data-orb-state]')).toHaveAttribute('data-renderer', 'css');
  await page.goto('/settings');
  await page.getByText('Animated 3D', { exact: true }).click();
  await page.goto('/');
  await expect(orb()).toHaveAttribute('data-renderer', 'dust');
});

test('with reduced motion the orb stays simple and still', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const still = await context.newPage();
  await signIn(still);
  await expect(still.locator('main [data-orb-state]').first()).toHaveAttribute(
    'data-renderer',
    'still',
  );
  await context.close();
});
