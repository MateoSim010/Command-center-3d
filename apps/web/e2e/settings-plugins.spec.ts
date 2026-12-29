import { expect, test } from '@playwright/test';

/** Plugins (Phase 6 · M41): made from your own agents, inspected, installed, removed. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };
type Agents = { agents: { name: string }[] };

test('makes a plugin, installs it after a preview, and removes it again', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
  const made = await page.request.post('/api/v1/agents', {
    headers,
    data: { name: 'Note keeper', instructions: 'Keep notes tidy.', tools: ['search_notes'] },
  });
  const agentId = ((await made.json()) as { agent: { id: string } }).agent.id;

  await page.goto('/settings');
  const card = page.getByRole('region', { name: 'Plugins' });
  const maker = card.getByRole('form', { name: 'Make a plugin' });
  await maker.getByLabel('Name', { exact: true }).fill('notes-kit');
  await maker.getByLabel('Note keeper').check();
  const download = page.waitForEvent('download');
  await maker.getByRole('button', { name: 'Download plugin' }).click();
  const file = await (await download).path();
  expect((await download).suggestedFilename()).toBe('notes-kit-1.0.0.acc-plugin.json');

  // Installed elsewhere: here, after the original is gone.
  await page.request.delete(`/api/v1/agents/${agentId}`, { headers });
  const installer = card.getByRole('form', { name: 'Install a plugin' });
  await installer.getByLabel('Plugin file (.json)').setInputFiles(file);
  const preview = installer.getByTestId('plugin-preview');
  await expect(preview).toContainText('notes-kit');
  await expect(preview).toContainText('Agent: Note keeper');
  await expect(preview).toContainText('Note keeper may read your notes, files or repositories');
  await preview.getByRole('button', { name: 'Install' }).click();
  await expect(installer.getByRole('status')).toHaveText('Installed notes-kit.');
  const item = card.getByRole('list', { name: 'Installed plugins' }).getByRole('listitem');
  await expect(item).toContainText('notes-kit');
  await expect(item).toContainText('Note keeper');
  const agents = (await (await page.request.get('/api/v1/agents')).json()) as Agents;
  expect(agents.agents.map((a) => a.name)).toContain('Note keeper');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);

  page.once('dialog', (d) => void d.accept());
  await card.getByRole('button', { name: 'Remove notes-kit' }).click();
  await expect(card.getByRole('list', { name: 'Installed plugins' })).toHaveCount(0);
  const after = (await (await page.request.get('/api/v1/agents')).json()) as Agents;
  expect(after.agents.map((a) => a.name)).not.toContain('Note keeper');
});
