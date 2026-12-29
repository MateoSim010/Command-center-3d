import { createECDH } from 'node:crypto';
import { expect, test } from '@playwright/test';

/**
 * Web Push (Phase 11 · M62): the devices that get notifications while the app is closed, in
 * Settings. A browser here cannot reach a real push service, so the test adds a device through
 * the API (with real keys) and never sends to it.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test('lists the devices that get push messages, and removes one', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', { headers, data: { language: 'en' } });

  const key = (await (await page.request.get('/api/v1/push/key')).json()) as { publicKey: string };
  expect(key.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const created = await page.request.post('/api/v1/push/subscriptions', {
    headers,
    data: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-not-a-real-device',
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: Buffer.alloc(16, 1).toString('base64url'),
      },
      label: 'Chrome on Android',
      lang: 'en',
    },
  });
  expect(created.status()).toBe(201);
  // An address that is not a browser's push service is refused.
  const refused = await page.request.post('/api/v1/push/subscriptions', {
    headers,
    data: {
      endpoint: 'https://example.com/push',
      keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: 'AAAAAAAAAAAAAAAAAAAAAA' },
    },
  });
  expect(refused.status()).toBe(400);

  await page.goto('/settings');
  const card = page.getByTestId('push-card');
  await expect(
    card.getByRole('heading', { name: 'Notifications when the app is closed' }),
  ).toBeVisible();
  await expect(card.getByTestId('push-toggle')).toBeVisible();
  const device = card.getByTestId('push-device');
  await expect(device).toHaveCount(1);
  await expect(device).toContainText('Chrome on Android');
  await expect(device).toContainText('via fcm.googleapis.com');
  await expect(device).toContainText('nothing sent yet');

  await device.getByRole('button', { name: 'Remove' }).click();
  await expect(card.getByTestId('push-device')).toHaveCount(0);
  await expect(card).toContainText('No devices yet.');
});
