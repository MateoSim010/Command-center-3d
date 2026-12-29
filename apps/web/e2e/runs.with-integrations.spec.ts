import { expect, type Page, test } from '@playwright/test';
import { type McpFixture, startMcpFixture } from '../../server/test/mcp-fixture.js';

/**
 * Integrations acceptance (Phase 5 · M35): the owner connects an MCP server, allows one tool and
 * keeps "Ask first" on the other, gives it to a new agent, and allows the call the agent wants
 * to make on the run page. A stand-in MCP server and mock Claude.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
let mcp: McpFixture;
let projectId: string;

test.beforeAll(async ({ browser }) => {
  mcp = await startMcpFixture('e2e-token');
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
      await page.request.post('/api/v1/projects', { headers, data: { name: 'Shop work' } })
    ).json()) as { project: { id: string } }
  ).project.id;
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.request.patch(`/api/v1/projects/${projectId}`, {
    headers,
    data: { archived: true },
  });
  await page.close();
  await mcp.close();
});

test('connect an MCP server and set what agents may do', async () => {
  await page.goto('/integrations');
  await page.getByLabel('Name', { exact: true }).fill('Shop');
  await page.getByLabel('Address').fill(mcp.url);
  await page.getByLabel('Token (optional)').fill('e2e-token');
  await page.getByRole('button', { name: 'Connect' }).click();

  await expect(page.getByTestId('integration-status')).toHaveText('Connected');
  await expect(page.getByText('list_items', { exact: true })).toBeVisible();
  await expect(page.getByText('The server says this only reads.')).toBeVisible();
  // Every tool starts at "Ask first"; reading the list is allowed from now on.
  await expect(page.getByLabel('Permission for create_item')).toHaveValue('ask');
  await page.getByLabel('Permission for list_items').selectOption('allow');
  await expect(page.getByLabel('Permission for list_items')).toHaveValue('allow');
  // The token is never shown again.
  await expect(page.getByText('e2e-token')).toHaveCount(0);
});

test('an agent with the integration waits for a yes before changing anything', async () => {
  await page.goto('/activity/agents/new');
  await page.getByLabel('Name', { exact: true }).fill('Shop keeper');
  await page.getByLabel('Instructions').fill('Keep the shop up to date.');
  for (const tool of ['list_project_folders', 'search_notes', 'read_note']) {
    await page.getByRole('checkbox', { name: new RegExp(tool) }).uncheck();
  }
  await page.getByRole('checkbox', { name: 'Shop' }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/activity$/);

  const { agents } = (await (await page.request.get('/api/v1/agents')).json()) as {
    agents: { id: string; name: string }[];
  };
  const agentId = agents.find((a) => a.name === 'Shop keeper')!.id;
  const { run } = (await (
    await page.request.post(`/api/v1/agents/${agentId}/runs`, {
      headers,
      data: { projectId, task: 'Add an item to the shop' },
    })
  ).json()) as { run: { id: string } };

  await page.goto(`/activity/runs/${run.id}`);
  const waiting = page.getByTestId('integration-call');
  await expect(waiting).toContainText('create_item');
  await expect(waiting).toContainText('Added by the agent');
  expect(mcp.items).toEqual(['First item']);
  await waiting.getByRole('button', { name: 'Allow', exact: true }).click();

  await expect(page.getByText('Mock agent answer: the shop is up to date.')).toBeVisible();
  expect(mcp.items).toEqual(['First item', 'Added by the agent']);
  expect(mcp.calls).toEqual(['list_items', 'create_item']);
});
