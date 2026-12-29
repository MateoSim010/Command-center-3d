import { readFileSync } from 'node:fs';
import { NOTIFICATION_ACTIONS, NOTIFICATION_KINDS } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { de } from './i18n/de.js';
import { en } from './i18n/en.js';
import { nl } from './i18n/nl.js';
import { deviceLabel, keyBytes } from './notify.js';

interface SwText {
  app: string;
  test: string;
  approvePlan: string;
  approveChanges: string;
  kind: Record<string, string>;
  action: Record<string, string>;
  daily: Record<string, string>;
  bundle: Record<string, string>;
}
type PushData = {
  kind?: string;
  id?: string;
  title?: string;
  body?: string;
  lang?: string;
  link?: string;
  actions?: unknown;
  bundle?: unknown;
};
interface Shown {
  title: string;
  options: { body?: string; tag?: string; actions?: unknown; data?: { url?: string } };
}

/** The service worker's own code, run with a stand-in `self`. */
function loadServiceWorker(fetchFn: typeof fetch = () => Promise.reject(new Error('offline'))) {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const listeners: Record<string, (event: unknown) => void> = {};
  const shown: Shown[] = [];
  const self = {
    registration: {
      showNotification: (title: string, options: Shown['options']) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
    },
    addEventListener: (name: string, fn: (e: unknown) => void) => (listeners[name] = fn),
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(
    'self',
    'fetch',
    `${source}\nreturn { TEXT, pushText, appPath, pushActions, act };`,
  ) as (
    s: typeof self,
    f: typeof fetch,
  ) => {
    TEXT: Record<'en' | 'nl' | 'de', SwText>;
    pushText: (d: PushData) => [string, string];
    appPath: (l: unknown) => string;
    pushActions: (d: PushData) => { action: string; title: string }[];
    act: (d: PushData, action: string) => Promise<void>;
  };
  return { ...run(self, fetchFn), listeners, shown };
}

describe('the service worker (M62)', () => {
  const sw = loadServiceWorker();

  it('says the same as the inbox, in every language', () => {
    for (const [lang, dict] of [
      ['en', en],
      ['nl', nl],
      ['de', de],
    ] as const) {
      const text = sw.TEXT[lang];
      for (const kind of NOTIFICATION_KINDS) {
        expect(text.kind[kind], `${lang} ${kind}`).toBe(dict[`inbox.kind.${kind}`]);
      }
      expect(text.approvePlan).toBe(dict['inbox.approvePlan']);
      expect(text.approveChanges).toBe(dict['inbox.approveChanges']);
      expect(text.app).toBe(dict['notify.title']);
      for (const k of ['completed', 'failed', 'waiting', 'running', 'queued', 'none'] as const) {
        expect(text.daily[k], `${lang} daily ${k}`).toBe(dict[`daily.${k}`]);
      }
      expect(text.bundle).toEqual({ title: dict['inbox.bundle'], more: dict['inbox.bundleMore'] });
      for (const action of NOTIFICATION_ACTIONS) {
        expect(text.action[action], `${lang} ${action}`).toBe(dict[`inbox.action.${action}`]);
      }
    }
  });

  it('shows a push message in the device language', () => {
    expect(
      sw.pushText({
        kind: 'task_failed',
        title: 'Check $& invoices',
        body: 'Timed out',
        lang: 'nl',
      }),
    ).toEqual(['Mislukt: Check $& invoices', 'Timed out']);
    expect(
      sw.pushText({ kind: 'approval_needed', title: 'Plan', body: 'plan', lang: 'en' }),
    ).toEqual(['Waiting for you: Plan', 'Open the plan to check, change or approve it.']);
    expect(sw.pushText({ kind: 'test', lang: 'fr' })[1]).toBe('Notifications work on this device.');
    expect(sw.pushText({ kind: 'unknown', title: 'x' })[0]).toBe('AI Command Center');
    expect(Object.keys(sw.listeners).sort()).toEqual([
      'activate',
      'fetch',
      'install',
      'notificationclick',
      'push',
    ]);
  });

  it('puts the daily briefing in words (M64)', () => {
    const body = JSON.stringify({ completed: 9, failed: 0, waiting: 2, running: 0, queued: 1 });
    expect(sw.pushText({ kind: 'daily_briefing', title: '2030-06-03', body, lang: 'nl' })).toEqual([
      'Je dagelijkse briefing',
      '9 klaar · wacht op jou: 2 · 1 in de wachtrij',
    ]);
    expect(sw.pushText({ kind: 'daily_briefing', body: 'not json', lang: 'en' })[1]).toBe(
      'Nothing happened since yesterday.',
    );
  });

  it('shows several notifications as one (M65)', () => {
    const items = [
      { kind: 'task_failed', title: 'Check $& invoices' },
      { kind: 'approval_needed', title: 'Launch' },
    ];
    expect(sw.pushText({ kind: 'bundle', lang: 'nl', bundle: { count: 5, items } })).toEqual([
      '5 nieuwe meldingen',
      'Mislukt: Check $& invoices\nWacht op jou: Launch\nEn nog 3',
    ]);
    expect(sw.pushText({ kind: 'bundle', lang: 'en', bundle: { count: 2, items } })).toEqual([
      '2 new notifications',
      'Failed: Check $& invoices\nWaiting for you: Launch',
    ]);
  });

  it('only opens links inside the app', () => {
    expect(sw.appPath('/activity/tasks/1')).toBe('/activity/tasks/1');
    for (const bad of ['https://evil.example', '//evil.example', 'javascript:alert(1)', null]) {
      expect(sw.appPath(bad)).toBe('/');
    }
  });
});

describe('buttons on a notification (M63)', () => {
  const id = '6f1c2a3e-1b2c-4d5e-8f90-123456789abc';

  it('shows only the buttons it knows, in the device language', () => {
    const sw = loadServiceWorker();
    expect(sw.pushActions({ lang: 'nl', actions: ['approve', 'decline', 'rm -rf'] })).toEqual([
      { action: 'approve', title: 'Goedkeuren' },
      { action: 'decline', title: 'Afwijzen' },
    ]);
    expect(sw.pushActions({ actions: 'retry' })).toEqual([]);
  });

  it('asks the server, and says what happened', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    let status = 200;
    const sw = loadServiceWorker((input, init) => {
      calls.push([input as string, init]);
      return Promise.resolve(new Response('{}', { status }));
    });
    await sw.act({ id, title: 'Launch', lang: 'en', link: '/activity/tasks/1' }, 'approve');
    expect(calls[0]?.[0]).toBe(`/api/v1/notifications/${id}/act`);
    expect(calls[0]?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-acc-request': '1' },
      body: JSON.stringify({ action: 'approve' }),
    });
    expect(sw.shown[0]?.title).toBe('Approved: Launch');

    status = 409;
    await sw.act({ id, title: 'Launch', lang: 'nl' }, 'decline');
    expect(sw.shown[1]?.options.body).toBe('Dit is al afgehandeld.');
    status = 401;
    await sw.act({ id, lang: 'en' }, 'retry');
    expect(sw.shown[2]?.options.body).toMatch(/Sign in/);

    // Nothing is sent for an unknown action or a made-up id.
    await sw.act({ id, lang: 'en' }, 'delete');
    await sw.act({ id: '../../settings', lang: 'en' }, 'approve');
    expect(calls).toHaveLength(3);
    expect(sw.shown[4]?.options.data?.url).toBe('/notifications');
  });
});

describe('push on this device (M62)', () => {
  it('names the device', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0',
      ),
    ).toBe('Edge on Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari on iPhone');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36')).toBe(
      'Chrome on Android',
    );
    expect(deviceLabel('curl/8')).toBe('Browser');
  });

  it('turns the server key into bytes', () => {
    const key = Buffer.alloc(65, 0xfb);
    key[0] = 4;
    expect(Array.from(keyBytes(key.toString('base64url')))).toEqual(Array.from(key));
  });
});
