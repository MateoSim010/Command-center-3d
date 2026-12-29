import { expect, type Page, test } from '@playwright/test';

/**
 * Local AI acceptance (Phase 2 · M10): connect Ollama by address, download a model only after
 * confirming its size, and get a chat reply from it. Runs against a mock Ollama, so nothing is
 * really downloaded.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const OLLAMA_URL = process.env.E2E_OLLAMA_URL ?? 'http://127.0.0.1:3198';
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
});

test.afterAll(async () => {
  // Later specs start without providers.
  await page.request.delete('/api/v1/providers/ollama/connection', { headers });
  await page.close();
});

test('connect Ollama by its address', async () => {
  await page.goto('/settings');
  const ollama = page.getByTestId('provider-ollama');
  await expect(ollama).toContainText('Free AI models on your own computer');
  await ollama.getByLabel('Ollama address').fill(OLLAMA_URL);
  await ollama.getByRole('button', { name: 'Connect' }).click();
  await expect(ollama.getByTestId('provider-status')).toHaveText(`Connected · ${OLLAMA_URL}`);
  await expect(ollama.getByTestId('local-models')).toContainText('No models yet.');
});

test('a model downloads only after confirming its size', async () => {
  const models = page.getByTestId('local-models');
  const row = models.getByRole('listitem').filter({ hasText: 'llama3.2:3b' });

  // Declining the confirmation downloads nothing.
  page.once('dialog', (d) => {
    expect(d.message()).toBe('Download llama3.2:3b (about 2.0 GB) to this computer?');
    void d.dismiss();
  });
  await row.getByRole('button', { name: 'Download' }).click();
  await expect(models.getByTestId('model-pull')).toHaveCount(0);

  page.once('dialog', (d) => void d.accept());
  await row.getByRole('button', { name: 'Download' }).click();
  await expect(models.getByTestId('model-pull')).toContainText('llama3.2:3b');
  await expect(models.getByText('Installed models').locator('..')).toContainText('llama3.2:3b', {
    timeout: 15_000,
  });
});

test('chat replies come from the local model', async () => {
  await page.getByRole('navigation').getByRole('link', { name: 'Command Center' }).click();
  // Wait for the landing's message box itself: Settings has text boxes of its own.
  await expect(page).toHaveURL(/\/$/);
  await page.getByLabel('Message', { exact: true }).fill('Hello from my own computer');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Local reply to: Hello from my own computer')).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('llama3.2:3b (local)').first()).toBeVisible();
});

test('meaning-based search uses a local model, downloaded only after confirming', async () => {
  await page.goto('/settings');
  // Its own card: other cards on this page have a "Turn on" button too (push, M62).
  const card = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Meaning-based search' }) })
    .last();
  const status = page.getByTestId('semantic-status');
  await expect(status).toHaveText('Off. Search uses words only.');

  await page.getByRole('radio', { name: /embeddinggemma/ }).check();
  await card.getByRole('button', { name: 'Turn on' }).click();
  await expect(status).toHaveText('embeddinggemma is not on this computer yet.');

  // Declining downloads nothing; accepting downloads it, then the notes are read.
  page.once('dialog', (d) => {
    expect(d.message()).toBe(
      'Download embeddinggemma (about 620 MB) to this computer for meaning-based search?',
    );
    void d.dismiss();
  });
  await page.getByRole('button', { name: 'Download embeddinggemma' }).click();
  await expect(status).toHaveText('embeddinggemma is not on this computer yet.');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Download embeddinggemma' }).click();
  await expect(status).toHaveText(/^On: \d+ sections can be found by meaning\.$/, {
    timeout: 15_000,
  });
  // An embedding model is not offered as a chat model.
  await expect(page.getByTestId('local-models')).not.toContainText('embeddinggemma');

  await card.getByRole('button', { name: 'Turn off' }).click();
  await expect(status).toHaveText('Off. Search uses words only.');
});
