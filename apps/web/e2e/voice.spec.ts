import { expect, type Page, test } from '@playwright/test';

/**
 * Voice acceptance (Phase 5 · M21): the owner turns voice on for this device, dictates a message
 * and hears the reply read by an on-device voice. The browser's speech engines are replaced by
 * stand-ins (a headless browser has neither a microphone nor voices); everything else is real.
 */

const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const headers = { 'x-acc-request': '1' };

test.describe.configure({ mode: 'serial', retries: 0 });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  // The chat page is tested here: the flat landing sends a message there (M48).
  await page.addInitScript(() => localStorage.setItem('acc.home', 'flat'));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const spoken: string[] = [];
    w.__spoken = spoken;
    const voices = [
      {
        name: 'Cloud Voice',
        lang: 'en-US',
        localService: false,
        voiceURI: 'cloud',
        default: false,
      },
      {
        name: 'Device Voice',
        lang: 'en-US',
        localService: true,
        voiceURI: 'device',
        default: true,
      },
    ];
    const synth = {
      getVoices: () => voices,
      speak: (u: { text: string; voice: { voiceURI: string } | null; onend?: () => void }) => {
        spoken.push(`${u.voice?.voiceURI ?? '?'}: ${u.text}`);
        setTimeout(() => u.onend?.(), 10);
      },
      cancel: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    w.SpeechSynthesisUtterance = class {
      text: string;
      voice: unknown = null;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    };
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      declare processLocally: boolean;
      onresult: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      start() {
        w.__recognitionLocal = this.processLocally;
        w.__recognitionLang = this.lang;
        const result = (text: string, isFinal: boolean) =>
          Object.assign([{ transcript: text }], { isFinal });
        setTimeout(
          () => this.onresult?.({ resultIndex: 0, results: [result('What is', false)] }),
          20,
        );
        setTimeout(
          () => this.onresult?.({ resultIndex: 0, results: [result('What is the plan', true)] }),
          60,
        );
      }
      stop() {
        setTimeout(() => this.onend?.(), 0);
      }
    }
    // Like a current Chrome: on-device recognition is offered (the property is on the prototype).
    Object.defineProperty(FakeRecognition.prototype, 'processLocally', {
      get(this: { _local?: boolean }) {
        return this._local ?? false;
      },
      set(this: { _local?: boolean }, v: boolean) {
        this._local = v;
      },
    });
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
  });
  await page.goto('/login');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada Owner/ })).toBeVisible();
  await page.request.put('/api/v1/providers/anthropic/connection', {
    headers,
    data: { apiKey: 'sk-ant-e2e-test-key' },
  });
});

test.afterAll(async () => {
  await page.request.delete('/api/v1/providers/anthropic/connection', { headers });
  await page.evaluate(() => localStorage.removeItem('acc.voice'));
  await page.close();
});

test('voice is off until turned on for this device; dictation fills the message', async () => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Dictate' })).toHaveCount(0);

  await page.goto('/settings');
  const voice = page.locator('section, div').filter({ hasText: 'Voice (this device)' }).last();
  await expect(voice).toContainText('the audio stays here');
  await page.getByLabel('Dictate messages with the microphone').check();
  await page.getByLabel('Read replies aloud when they finish').check();
  // Only on-device voices are offered.
  await expect(page.getByRole('combobox', { name: 'Voice' }).locator('option')).toHaveText([
    'Automatic',
    'Device Voice',
  ]);

  await page.goto('/');
  await page.getByRole('button', { name: 'Dictate' }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('What is the plan');
  expect(
    await page.evaluate(() => (window as unknown as Record<string, unknown>).__recognitionLocal),
  ).toBe(true);
  await page.getByRole('button', { name: 'Stop dictating' }).click();
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page).toHaveURL(/\/chats\//);
  const reply = page.locator('[data-role="assistant"]');
  await expect(reply).toHaveAttribute('data-status', 'complete');

  // The finished reply is read aloud by the device voice, without markup.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken))
    .toEqual([expect.stringMatching(/^device: Mock reply to: What is the plan/)]);
  await reply.getByRole('button', { name: 'Read aloud' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length))
    .toBe(2);
});
