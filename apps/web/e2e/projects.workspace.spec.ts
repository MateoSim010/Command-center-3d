import { expect, type Page, test } from '@playwright/test';

/**
 * Adaptive project workspace acceptance (Phase 5 · M33): a panel with something waiting moves
 * up, the owner pins, widens and hides panels, saves the arrangement as a layout, applies it to
 * another project and goes back to the default.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;
const projects: string[] = [];

const createProject = async (name: string) => {
  const res = await page.request.post('/api/v1/projects', { headers, data: { name } });
  const id = ((await res.json()) as { project: { id: string } }).project.id;
  projects.push(id);
  return id;
};
/** The panels as shown, top to bottom. */
const order = () =>
  page.locator('[data-panel]').evaluateAll((els) => els.map((e) => e.getAttribute('data-panel')));
/** Out of the workspace, so the order may adapt. */
const away = () => page.mouse.move(2, 2);

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
});

test.afterAll(async () => {
  for (const id of projects) {
    await page.request.patch(`/api/v1/projects/${id}`, { headers, data: { archived: true } });
  }
  await page.close();
});

test('panels adapt, are arranged, saved as a layout and reused', async () => {
  const shop = await createProject('Layout shop');
  await page.request.post(`/api/v1/projects/${shop}/decisions`, {
    headers,
    data: { title: 'Pick a payment provider', decision: 'Use Mollie.' },
  });

  await page.goto(`/projects/${shop}`);
  await away();
  // The decision waiting for the owner brings its panel up, under the pinned overview.
  await expect
    .poll(order)
    .toEqual([
      'overview',
      'decisions',
      'chats',
      'settings',
      'runs',
      'research',
      'results',
      'resources',
    ]);
  await expect(page.locator('[data-panel="decisions"]')).toContainText('Needs you');

  await page.getByRole('button', { name: 'Arrange' }).click();
  await page.getByRole('button', { name: 'Pin Agent activity' }).click();
  await page.getByRole('button', { name: 'Show Research' }).click();
  // The checkbox shows the saved state, so it changes once the cache has the new value.
  const adaptive = page.getByLabel('Move panels with something waiting or running up');
  await adaptive.click();
  await expect(adaptive).not.toBeChecked();
  await away();
  await expect
    .poll(order)
    .toEqual(['overview', 'runs', 'chats', 'decisions', 'results', 'resources', 'settings']);
  await expect(page.getByRole('button', { name: 'Pin Agent activity' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('button', { name: 'Full width for Decisions' }).click();
  await expect(page.locator('[data-panel="decisions"]')).toHaveClass(/lg:col-span-2/);

  await page.getByLabel('Save as layout').fill('Coding');
  await page.getByRole('button', { name: 'Save layout' }).click();
  await expect(page.getByRole('option', { name: 'Coding' })).toBeAttached();

  // A reload keeps the arrangement.
  await page.reload();
  await away();
  await expect
    .poll(order)
    .toEqual(['overview', 'runs', 'chats', 'decisions', 'results', 'resources', 'settings']);

  // Another project takes the saved layout.
  const blog = await createProject('Layout blog');
  await page.goto(`/projects/${blog}`);
  await page.getByLabel('Layout', { exact: true }).selectOption({ label: 'Coding' });
  await away();
  await expect
    .poll(order)
    .toEqual(['overview', 'runs', 'chats', 'decisions', 'results', 'resources', 'settings']);
  await expect(page.getByLabel('Layout', { exact: true })).toHaveValue(/[0-9a-f-]{36}/);

  // And back to the default.
  await page.getByLabel('Layout', { exact: true }).selectOption({ label: 'Default' });
  await away();
  await expect(page.locator('[data-panel="research"]')).toBeVisible();
  await expect.poll(async () => (await order()).length).toBe(8);
});

test('a phone shows one column without sideways scrolling', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/projects/${projects[0]}`);
  await page.getByRole('button', { name: 'Arrange' }).click();
  await expect(page.getByTestId('arrange-panel').first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await page.setViewportSize({ width: 1280, height: 720 });
});
