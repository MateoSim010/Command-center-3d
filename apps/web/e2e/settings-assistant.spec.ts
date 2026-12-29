import { expect, test } from '@playwright/test';

/** The assistant's personality (Phase 9 · M49): name, personality and the owner's wishes. */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test('the owner names the assistant and sets how it talks', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
  await page.goto('/settings');

  // The card is the heading's parent.
  const card = page.getByRole('heading', { name: 'Assistant', exact: true }).locator('..');
  const name = card.getByLabel('Name', { exact: true });
  await expect(name).toHaveValue('Jarvis');
  await expect(page.getByTestId('persona-hint')).toContainText('dry sense of humour');

  await card.getByText('Plain', { exact: true }).click();
  await expect(page.getByTestId('persona-hint')).toContainText('no small talk');

  const save = card.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await name.fill('Friday');
  await page.getByLabel('Your wishes (optional)').fill('Call me boss.');
  await save.click();
  await expect(save).toBeDisabled();

  await page.reload();
  await expect(card.getByLabel('Name', { exact: true })).toHaveValue('Friday');
  await expect(page.getByLabel('Your wishes (optional)')).toHaveValue('Call me boss.');
  await expect(page.getByRole('radio', { name: 'Plain' })).toBeChecked();

  // Back to the defaults, for the specs after this one.
  await page.request.patch('/api/v1/settings', {
    headers,
    data: { assistantName: 'Jarvis', personality: 'butler', personaNotes: '' },
  });
});
