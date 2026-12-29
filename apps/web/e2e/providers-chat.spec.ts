import { expect, type Page, test } from '@playwright/test';

// Runs after projects-chats.spec.ts against the mock Anthropic API started by
// playwright.config.ts, which accepts only this key.
const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const KEY = 'sk-ant-e2e-test-key';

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

const messages = () => page.getByRole('list', { name: 'Messages' });
const goHome = () =>
  page.getByRole('navigation').getByRole('link', { name: 'Command Center' }).click();

test('without a provider, the conversation page points to Settings', async () => {
  await page.getByLabel('Message', { exact: true }).fill('Are you there?');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.getByRole('link', { name: 'Connect an AI provider' })).toBeVisible();
});

test('a rejected key is not stored; a valid key connects', async () => {
  await page.getByRole('link', { name: 'Connect an AI provider' }).click();
  const anthropic = page.getByTestId('provider-anthropic');
  await anthropic.getByLabel('API key').fill('sk-ant-wrong-key-123');
  await anthropic.getByRole('button', { name: 'Connect' }).click();
  await expect(anthropic.getByRole('alert')).toBeVisible();
  await expect(anthropic).toContainText('Not connected');

  await anthropic.getByLabel('API key').fill(KEY);
  await anthropic.getByRole('button', { name: 'Connect' }).click();
  await expect(anthropic.getByTestId('provider-status')).toHaveText(/Connected · key ending …-key/);
  await expect(page.locator('body')).not.toContainText(KEY);
});

test('Command Center message gets a streamed reply', async () => {
  await goHome();
  await page.getByLabel('Message', { exact: true }).fill('Summarise our launch plan');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chats\//);
  const reply = messages().locator('[data-role="assistant"]');
  await expect(reply).toContainText('Mock reply to: Summarise our launch plan');
  await expect(reply).toHaveAttribute('data-status', 'complete');
  // A short, simple request is routed automatically to the cheapest fast model.
  await expect(reply.getByTestId('reply-meta')).toContainText(/Auto · Claude Haiku 5\.5 · <?\$\d/);
  await reply.getByTestId('reply-meta').click();
  await expect(reply.getByTestId('routing-reason')).toHaveText(
    'Short, simple request: Claude Haiku 5.5 is the cheapest fast model.',
  );
});

test('a follow-up uses the chosen model and keeps history across reload', async () => {
  await page.getByLabel('Model').selectOption({ label: 'Claude Opus 5.5' });
  await page.getByLabel('Message', { exact: true }).fill('And the risks?');
  await page.keyboard.press('Enter');
  const replies = messages().locator('[data-role="assistant"]');
  await expect(replies.nth(1)).toContainText('Mock reply to: And the risks?');
  await expect(replies.nth(1).getByTestId('reply-meta')).toContainText(
    'Your choice · Claude Opus 5.5',
  );
  await page.reload();
  await expect(messages().locator('[data-role="assistant"]')).toHaveCount(2);

  // One button copies the whole reply (a stand-in clipboard: a test may not use the real one).
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => {
      document.body.dataset.copied = text;
      return Promise.resolve();
    };
  });
  await replies.nth(1).getByRole('button', { name: 'Copy reply' }).click();
  await expect(replies.nth(1).getByRole('button', { name: 'Reply copied' })).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    /^Mock reply to: And the risks/,
  );
});

test('Stop ends a reply early and keeps the partial text', async () => {
  await page.getByLabel('Message', { exact: true }).fill('Write a long essay');
  await page.keyboard.press('Enter');
  const last = messages().locator('[data-role="assistant"]').last();
  await expect(last).toContainText('word3');
  await expect(last).toHaveAttribute('data-status', 'streaming');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(last).toHaveAttribute('data-status', 'error');
  await expect(last).toContainText('Stopped.');
  await expect(last).not.toContainText('word499');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
});

test('usage shows in Settings; a hard global budget pauses replies', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByTestId('usage-total')).not.toHaveText('$0.00');
  await page.getByRole('button', { name: 'Set budget' }).click();
  await page.getByLabel('Monthly limit (USD)').fill('0.01');
  await page.getByRole('button', { name: 'Save budget' }).click();
  // The mock's replies cost fractions of a cent, so 0.01 is not reached yet.
  await expect(page.getByTestId('budget-state')).toHaveText(/Within budget|Approaching/);

  // Lower it below what was already spent (the form's minimum is a cent, so use the API).
  const res = await page.request.put('/api/v1/budgets/global', {
    headers: { 'x-acc-request': '1' },
    data: { monthlyLimitUsd: 0.000001, hardLimit: true },
  });
  expect(res.ok()).toBe(true);
  await page.reload();
  await expect(page.getByTestId('budget-state')).toHaveText('Limit reached');

  await goHome();
  await page.getByLabel('Message', { exact: true }).fill('One more question');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.getByRole('status')).toContainText('Replies are paused');
  await page.getByRole('button', { name: 'Generate reply' }).click();
  await expect(page.getByRole('alert')).toContainText('monthly budget');

  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Remove budget' }).click();
  await expect(page.getByText('No budget set.')).toBeVisible();
});

test('a project default model is used for its conversations', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name').fill('Research');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByLabel('Default model').selectOption({ label: 'Claude Sonnet 5.5' });
  await expect(page.getByLabel('Default model')).toHaveValue('claude-sonnet-5-5');

  await page.getByRole('button', { name: 'New conversation' }).click();
  await expect(page.getByLabel('Model')).toContainText('Project default · Claude Sonnet 5.5');
  await page.getByLabel('Message', { exact: true }).fill('Hello project');
  await page.keyboard.press('Enter');
  const reply = messages().locator('[data-role="assistant"]');
  await expect(reply.getByTestId('reply-meta')).toContainText(
    'Project default · Claude Sonnet 5.5',
  );
});

test('removing the provider deletes the key', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const anthropic = page.getByTestId('provider-anthropic');
  await anthropic.getByRole('button', { name: 'Remove' }).click();
  await expect(anthropic).toContainText('Not connected');
});
