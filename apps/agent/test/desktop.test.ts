import { desktopFrameSchema } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { agentConfigSchema, setDesktop } from '../src/config.js';
import { fakeDesktopDriver, keyStrokes, windowsDesktopDriver } from '../src/desktop.js';
import { AgentError } from '../src/guard.js';
import { createContext, handle, type HandlerContext } from '../src/handlers.js';

const ctx = (enabled: boolean, driver = fakeDesktopDriver()): HandlerContext =>
  createContext([], [], [], undefined, { enabled, driver });

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AgentError);
  expect((err as AgentError).code).toBe(code);
}

describe('desktop control on the local agent (M26)', () => {
  it('is off unless turned on in the config, and says how to turn it on', async () => {
    const c = ctx(false);
    expect(await handle(c, 'desktop.status', {})).toMatchObject({ enabled: false, ready: false });
    await rejects(handle(c, 'desktop.screenshot', {}), 'desktop_off');
    await rejects(handle(c, 'desktop.act', { action: 'type', text: 'hi' }), 'desktop_off');
    expect(agentConfigSchema.parse({}).desktop).toBe(false);
    expect(setDesktop(agentConfigSchema.parse({}), true).desktop).toBe(true);
  });

  it('takes a scaled screenshot with the screen size and the pointer', async () => {
    const c = ctx(true);
    expect(await handle(c, 'desktop.status', {})).toEqual({
      enabled: true,
      supported: true,
      ready: true,
      reason: null,
    });
    const frame = desktopFrameSchema.parse(
      await handle(c, 'desktop.screenshot', { maxWidth: 1280, maxHeight: 800 }),
    );
    expect(frame).toMatchObject({
      width: 1280,
      height: 720,
      screenWidth: 1920,
      screenHeight: 1080,
    });
    expect(Buffer.from(frame.image, 'base64').subarray(1, 4).toString()).toBe('PNG');
  });

  it('carries out valid actions and refuses invalid ones', async () => {
    const driver = fakeDesktopDriver();
    const c = ctx(true, driver);
    await handle(c, 'desktop.act', { action: 'click', x: 10, y: 20 });
    await handle(c, 'desktop.act', { action: 'key', combo: 'Ctrl+S' });
    expect(driver.actions).toEqual([
      { action: 'click', x: 10, y: 20, button: 'left', double: false },
      { action: 'key', combo: 'ctrl+s' },
    ]);
    await rejects(
      handle(c, 'desktop.act', { action: 'key', combo: 'ctrl+alt+launch' }),
      'bad_request',
    );
    await rejects(handle(c, 'desktop.act', { action: 'click', x: -1, y: 0 }), 'bad_request');
    await rejects(
      handle(c, 'desktop.act', { action: 'type', text: 'x'.repeat(2001) }),
      'bad_request',
    );
    await rejects(handle(c, 'desktop.act', { action: 'run', command: 'calc' }), 'bad_request');
    expect(driver.actions).toHaveLength(2);
  });

  it('waits for a locked computer instead of acting on it', async () => {
    const driver = fakeDesktopDriver();
    driver.locked = true;
    const c = ctx(true, driver);
    expect(await handle(c, 'desktop.status', {})).toMatchObject({ ready: false });
    await rejects(handle(c, 'desktop.screenshot', {}), 'session_locked');
    await rejects(handle(c, 'desktop.act', { action: 'type', text: 'hi' }), 'session_locked');
    expect(driver.actions).toHaveLength(0);
  });

  it('maps key names to Windows key codes, with the extended flag for arrows', () => {
    expect(keyStrokes('ctrl+shift+s')).toEqual([
      { vk: 0x11, ext: false },
      { vk: 0x10, ext: false },
      { vk: 0x53, ext: false },
    ]);
    expect(keyStrokes('up')).toEqual([{ vk: 0x26, ext: true }]);
    expect(keyStrokes('f5')).toEqual([{ vk: 0x74, ext: false }]);
  });

  // Reads the session state only (and takes a screenshot when there is a screen): no input.
  it.runIf(process.platform === 'win32')(
    'the Windows driver reports whether the desktop can be used',
    async () => {
      const driver = await windowsDesktopDriver();
      try {
        const s = await driver.status();
        expect(typeof s.ready).toBe('boolean');
        if (s.ready) {
          const frame = desktopFrameSchema.parse(await driver.screenshot(640, 400));
          expect(frame.width).toBeLessThanOrEqual(640);
          expect(frame.height).toBeLessThanOrEqual(400);
          expect(Buffer.from(frame.image, 'base64').subarray(0, 2)).toEqual(
            Buffer.from([0xff, 0xd8]),
          );
        } else {
          expect(s.reason).toBeTruthy();
        }
      } finally {
        driver.close();
      }
    },
    30_000,
  );
});
