import { expect, test } from '@playwright/test';

/**
 * Result workspace (Phase 7 · M45, spec §18): keep a reply as a result, edit it into a new
 * version, compare the two, approve one, download it, and find it on the Results page and in
 * the project's workspace.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test('a reply is kept, edited, compared, approved and downloaded', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  const project = (await (
    await page.request.post('/api/v1/projects', {
      headers,
      data: { name: 'Results project', description: '' },
    })
  ).json()) as { project: { id: string } };
  const conv = (await (
    await page.request.post('/api/v1/conversations', {
      headers,
      data: { projectId: project.project.id },
    })
  ).json()) as { conversation: { id: string } };

  await page.goto(`/chats/${conv.conversation.id}`);
  await page.getByLabel('Message', { exact: true }).fill('Draft the launch checklist');
  await page.keyboard.press('Enter');
  const reply = page
    .getByRole('list', { name: 'Messages' })
    .locator('[data-role="assistant"]')
    .first();
  await expect(reply).toHaveAttribute('data-status', 'complete', { timeout: 15_000 });

  await reply.getByRole('button', { name: 'Save as result' }).click();
  await reply.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(reply.getByRole('status')).toContainText('Saved as version 1.');
  await reply.getByRole('link', { name: 'Open' }).click();

  await expect(page.getByText('Generated · editable')).toBeVisible();
  await expect(page.getByTestId('result-preview')).toContainText(
    'Mock reply to: Draft the launch checklist',
  );
  await expect(page.getByLabel('Project')).toHaveValue(project.project.id);

  // Edit: a new version, the first stays as it was.
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Content').fill('# Launch checklist\n\n- Book the venue\n- Send invites');
  await page.getByLabel('What changed (optional)').fill('Turned into a list');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  const versions = page.getByRole('list', { name: 'Versions' });
  await expect(versions.getByRole('button')).toHaveCount(2);
  await expect(versions.locator('[aria-current="true"]')).toContainText('Version 2');
  await expect(page.getByTestId('result-preview').getByRole('heading')).toHaveText(
    'Launch checklist',
  );
  await expect(page.getByText(/Your edit · .* · Turned into a list/)).toBeVisible();

  // Compare with version 1.
  await page.getByLabel('Compare with').selectOption({ label: 'Version 1' });
  await expect(page.getByText('Changes from version 1 to 2')).toBeVisible();
  const diff = page.getByTestId('result-diff');
  await expect(diff.getByLabel('Added').first()).toBeVisible();
  await expect(diff.getByLabel('Removed').first()).toBeVisible();
  await expect(diff).toContainText('- Book the venue');
  await page.screenshot({ path: test.info().outputPath('compare.png'), fullPage: true });
  await page.getByLabel('Compare with').selectOption({ label: 'Don’t compare' });

  // Approve, then download what was approved.
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: 'Withdraw approval' })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/-v2\.md$/);
  const saved = await download.path();
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(saved, 'utf8')).toContain('- Send invites');

  // The Results page and the project's workspace list it.
  await page.getByRole('link', { name: '← All results' }).click();
  const list = page.getByRole('list', { name: 'Results' });
  const item = list.getByRole('link').filter({ hasText: 'Results project' }).first();
  await expect(item).toContainText('2 versions');
  await expect(item).toContainText('v2 approved');
  await page.getByLabel('Kind').selectOption({ label: 'Table' });
  await expect(page.getByText(/No results yet/)).toBeVisible();
  await expect(list.getByRole('link')).toHaveCount(0);
  await page.getByLabel('Kind').selectOption({ label: 'All kinds' });

  await page.goto(`/projects/${project.project.id}`);
  await expect(
    page.locator('[data-panel="results"]').getByRole('link').filter({ hasText: '2 versions' }),
  ).toBeVisible();

  // Saving the same reply again as the next version of the result.
  await page.goto(`/chats/${conv.conversation.id}`);
  await reply.getByRole('button', { name: 'Save as result' }).click();
  await reply.getByLabel('Save as').selectOption({ index: 1 });
  await reply.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(reply.getByRole('status')).toContainText('Saved as version 3.');

  // The edit and the approval are in the audit log.
  await page.goto('/settings/audit');
  await page.getByLabel('Category').selectOption({ label: 'Results' });
  const log = page.getByRole('table', { name: 'Audit log' });
  await expect(log.locator('tr[data-action="result.approve"]')).toHaveCount(1);
  await expect(log.locator('tr[data-action="result.edit"]')).toHaveCount(1);
  await expect(log.locator('tr[data-action="result.export"]')).toHaveCount(1);

  // Phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/results');
  await page.getByRole('list', { name: 'Results' }).getByRole('link').first().click();
  await expect(page.getByTestId('mobile-tabs')).toBeVisible();
  await expect(page.getByTestId('result-preview')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath('phone.png'), fullPage: true });
});
