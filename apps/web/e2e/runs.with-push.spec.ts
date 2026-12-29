import { type CDPSession, expect, type Page, test, type Worker } from '@playwright/test';

/**
 * Phase 11 · M66: a push message in a real browser. The browser hands it to the real service
 * worker, which shows the notification; its button works with the browser's own sign-in. Only
 * the way through Google's or Apple's push service is left out: the message arrives through
 * the browser's developer tools.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

// Full Chromium (still without a window): the smaller headless shell never shows notifications.
test.use({ channel: 'chromium' });

interface Shown {
  title: string;
  body: string;
  actions: string[];
  data: Record<string, unknown>;
}

/** The service worker as a page of the app gets it (it registers itself only in a build). */
async function serviceWorker(
  page: Page,
): Promise<{ worker: Worker; push: (d: object) => Promise<void> }> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0]) resolve(registrations[0].registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  const found = page.context().waitForEvent('serviceworker');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  const registrationId = await registered;
  const origin = new URL(page.url()).origin;
  return {
    worker: await found,
    push: async (data) => {
      await cdp.send('ServiceWorker.deliverPushMessage', {
        origin,
        registrationId,
        data: JSON.stringify(data),
      });
    },
  };
}
/**
 * Keeps what the browser accepted to show. Asking it afterwards (`getNotifications`) now and then
 * misses the newest one in a headless browser, although it was shown.
 */
const record = (worker: Worker) =>
  worker.evaluate(() => {
    const scope = self as unknown as {
      registration: ServiceWorkerRegistration;
      shown: unknown[];
    };
    const show = scope.registration.showNotification.bind(scope.registration);
    scope.shown = [];
    scope.registration.showNotification = async (title, options) => {
      await show(title, options);
      const {
        body = '',
        data,
        actions = [],
      } = (options ?? {}) as Partial<{
        body: string;
        data: unknown;
        actions: { action: string }[];
      }>;
      scope.shown.push({ title, body, data, actions: actions.map((x) => x.action) });
    };
  });
const shown = (worker: Worker) =>
  worker.evaluate(() => (self as unknown as { shown: unknown[] }).shown) as Promise<Shown[]>;
/** What the button does; a real press on a system notification cannot be made in a test. */
const press = (worker: Worker, data: object, action: string) =>
  worker.evaluate(
    ([d, a]) => (self as unknown as { act: (d: unknown, a: unknown) => Promise<void> }).act(d, a),
    [data, action] as const,
  );

test('a push message shows a notification, and its button declines the plan', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications']);
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.patch('/api/v1/settings', {
    headers,
    data: { language: 'en', autoStartPlans: false },
  });
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
  const { project } = (await (
    await page.request.post('/api/v1/projects', { headers, data: { name: 'Push work' } })
  ).json()) as { project: { id: string } };

  try {
    const { worker, push } = await serviceWorker(page);
    await record(worker);

    // Several at once: one notification that names them, without buttons.
    await push({
      id: crypto.randomUUID(),
      kind: 'bundle',
      title: '',
      body: '',
      link: '/notifications',
      lang: 'nl',
      actions: [],
      bundle: { count: 4, items: [{ kind: 'task_failed', title: 'Facturen' }] },
    });
    await expect
      .poll(() => shown(worker))
      .toEqual([
        expect.objectContaining({
          title: '4 nieuwe meldingen',
          body: 'Mislukt: Facturen\nEn nog 3',
          actions: [],
        }),
      ]);

    // A plan that really waits, as the server would push it.
    const { task } = (await (
      await page.request.post('/api/v1/tasks', {
        headers,
        data: { projectId: project.id, description: 'Plan the push launch' },
      })
    ).json()) as { task: { id: string } };
    let n: { id: string; title: string; kind: string; actions: string[] } | undefined;
    await expect
      .poll(
        async () => {
          const box = (await (await page.request.get('/api/v1/notifications')).json()) as {
            notifications: NonNullable<typeof n>[];
          };
          n = box.notifications.find((x) => x.title === 'Plan the push launch');
          return n?.actions;
        },
        { timeout: 15_000 },
      )
      .toEqual(['approve', 'decline']);
    await push({ ...n, body: 'plan', link: `/activity/tasks/${task.id}`, lang: 'en' });
    await expect
      .poll(async () => (await shown(worker)).map((x) => x.title))
      .toContain('Waiting for you: Plan the push launch');
    const notification = (await shown(worker)).find((x) => x.title.startsWith('Waiting'))!;
    expect(notification.actions).toEqual(['approve', 'decline']);

    await press(worker, notification.data, 'decline');
    await expect
      .poll(async () => (await shown(worker)).map((x) => x.title))
      .toContain('Declined: Plan the push launch');
    const after = (await (await page.request.get(`/api/v1/tasks/${task.id}`)).json()) as {
      task: { status: string };
    };
    expect(after.task.status).toBe('cancelled');

    // Pressed again, and signed out: it says so, and nothing happens.
    await press(worker, notification.data, 'approve');
    await expect
      .poll(async () => (await shown(worker)).map((x) => x.body))
      .toContain('This was already dealt with.');
    await page.request.post('/api/v1/auth/logout', { headers });
    await press(worker, notification.data, 'approve');
    await expect
      .poll(async () => (await shown(worker)).map((x) => x.body))
      .toContain('Sign in to the Command Center to do this.');
  } finally {
    await page.request.post('/api/v1/auth/login', { headers, data: owner });
    await page.request.patch('/api/v1/settings', { headers, data: { autoStartPlans: true } });
    await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
    await page.request.patch(`/api/v1/projects/${project.id}`, {
      headers,
      data: { archived: true },
    });
    const box = (await (await page.request.get('/api/v1/notifications')).json()) as {
      notifications: { id: string }[];
    };
    for (const x of box.notifications) {
      await page.request.delete(`/api/v1/notifications/${x.id}`, { headers });
    }
  }
});
