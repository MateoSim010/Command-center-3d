import { deflateSync } from 'node:zlib';
import {
  type DesktopAction,
  desktopActionSchema,
  type DesktopFrame,
  desktopScreenshotParamsSchema,
  type DesktopStatus,
} from '@acc/contracts';
import { AgentError } from './guard.js';

/**
 * Desktop control (M26): screenshots, clicks, typing, keys and scrolling on this computer, for
 * an agent run the owner watches in the Live Agent View. Off unless the owner turned it on here
 * (`acc-agent desktop on`). It works only in the signed-in, unlocked session the agent runs in:
 * a locked screen is reported, never bypassed (spec §10.6). Nothing is recorded: a screenshot is
 * taken when asked and handed over, not kept.
 */
export interface DesktopDriver {
  readonly supported: boolean;
  /** Ready to be used now, or why not. */
  status(): Promise<{ ready: boolean; reason: string | null }>;
  screenshot(maxWidth: number, maxHeight: number): Promise<DesktopFrame>;
  act(action: DesktopAction): Promise<void>;
  close(): void;
}

export interface DesktopContext {
  /** Turned on in the agent's config. */
  enabled: boolean;
  driver: DesktopDriver;
}

// ── Key names → Windows virtual-key codes ───────────────────────────────────────────────────

const VK: Record<string, number> = {
  ctrl: 0x11,
  alt: 0x12,
  shift: 0x10,
  win: 0x5b,
  enter: 0x0d,
  tab: 0x09,
  escape: 0x1b,
  backspace: 0x08,
  delete: 0x2e,
  space: 0x20,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  insert: 0x2d,
};
for (let i = 1; i <= 12; i++) VK[`f${i}`] = 0x6f + i;
for (const c of 'abcdefghijklmnopqrstuvwxyz0123456789') VK[c] = c.toUpperCase().charCodeAt(0);
/** Keys that need the "extended" flag, or Windows reads them as the number pad. */
const EXTENDED = new Set([
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  'delete',
  'win',
]);

/** "ctrl+s" → the keys to press in order (released in reverse). */
export function keyStrokes(combo: string): { vk: number; ext: boolean }[] {
  return combo.split('+').map((k) => {
    const vk = VK[k];
    if (vk === undefined) throw new AgentError('bad_request', `Unknown key: ${k}`);
    return { vk, ext: EXTENDED.has(k) };
  });
}

// ── Windows: user32 and gdi32, called directly ──────────────────────────────────────────────

const MOUSE = {
  left: [0x0002, 0x0004],
  right: [0x0008, 0x0010],
  middle: [0x0020, 0x0040],
} as const;
const MOUSEEVENTF_WHEEL = 0x0800;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const SRCCOPY = 0x00cc0020;
const CAPTUREBLT = 0x40000000;
const HALFTONE = 4;
const DESKTOP_SWITCHDESKTOP = 0x0100;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The Windows driver: the agent process becomes DPI-aware, so screen size, pointer and clicks
 * are all in physical pixels. Mouse and keyboard go through SendInput, exactly as if the owner
 * used them: what a user cannot do (Ctrl+Alt+Del, the lock screen) the agent cannot do either.
 */
export async function windowsDesktopDriver(): Promise<DesktopDriver> {
  const koffi = (await import('koffi')).default;
  const jpeg = (await import('jpeg-js')).default;
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const kernel32 = koffi.load('kernel32.dll');

  koffi.struct('ACC_POINT', { x: 'int32', y: 'int32' });
  const MOUSEINPUT = koffi.struct('ACC_MOUSEINPUT', {
    dx: 'int32',
    dy: 'int32',
    mouseData: 'uint32',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });
  const KEYBDINPUT = koffi.struct('ACC_KEYBDINPUT', {
    wVk: 'uint16',
    wScan: 'uint16',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });
  const INPUT = koffi.struct('ACC_INPUT', {
    type: 'uint32',
    u: koffi.union('ACC_INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT }),
  });
  koffi.struct('ACC_BITMAPINFOHEADER', {
    biSize: 'uint32',
    biWidth: 'int32',
    biHeight: 'int32',
    biPlanes: 'uint16',
    biBitCount: 'uint16',
    biCompression: 'uint32',
    biSizeImage: 'uint32',
    biXPelsPerMeter: 'int32',
    biYPelsPerMeter: 'int32',
    biClrUsed: 'uint32',
    biClrImportant: 'uint32',
  });

  const SetProcessDPIAware = user32.func('bool __stdcall SetProcessDPIAware()');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ ACC_POINT *point)');
  const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');
  const SendInput = user32.func(
    'uint32 __stdcall SendInput(uint32 count, ACC_INPUT *inputs, int size)',
  );
  const OpenInputDesktop = user32.func(
    'void * __stdcall OpenInputDesktop(uint32 flags, bool inherit, uint32 access)',
  );
  const SwitchDesktop = user32.func('bool __stdcall SwitchDesktop(void *desktop)');
  const CloseDesktop = user32.func('bool __stdcall CloseDesktop(void *desktop)');
  const GetDC = user32.func('void * __stdcall GetDC(void *window)');
  const ReleaseDC = user32.func('int __stdcall ReleaseDC(void *window, void *dc)');
  const CreateCompatibleDC = gdi32.func('void * __stdcall CreateCompatibleDC(void *dc)');
  const CreateCompatibleBitmap = gdi32.func(
    'void * __stdcall CreateCompatibleBitmap(void *dc, int width, int height)',
  );
  const SelectObject = gdi32.func('void * __stdcall SelectObject(void *dc, void *object)');
  const SetStretchBltMode = gdi32.func('int __stdcall SetStretchBltMode(void *dc, int mode)');
  const SetBrushOrgEx = gdi32.func(
    'bool __stdcall SetBrushOrgEx(void *dc, int x, int y, void *previous)',
  );
  const StretchBlt = gdi32.func(
    'bool __stdcall StretchBlt(void *dest, int x, int y, int w, int h, void *src, int sx, int sy, int sw, int sh, uint32 rop)',
  );
  const GetDIBits = gdi32.func(
    'int __stdcall GetDIBits(void *dc, void *bitmap, uint32 start, uint32 lines, _Out_ uint8_t *bits, ACC_BITMAPINFOHEADER *info, uint32 usage)',
  );
  const DeleteObject = gdi32.func('bool __stdcall DeleteObject(void *object)');
  const DeleteDC = gdi32.func('bool __stdcall DeleteDC(void *dc)');
  const GetCurrentProcessId = kernel32.func('uint32 __stdcall GetCurrentProcessId()');
  const ProcessIdToSessionId = kernel32.func(
    'bool __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)',
  );

  SetProcessDPIAware();
  const inputSize = koffi.sizeof(INPUT);
  const send = (input: Record<string, unknown>) => {
    if (SendInput(1, input, inputSize) !== 1) {
      throw new AgentError('internal', 'Windows refused the input (another app may block it).');
    }
  };
  const mouse = (dwFlags: number, mouseData = 0) =>
    send({
      type: 0,
      u: { mi: { dx: 0, dy: 0, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } },
    });
  const key = (wVk: number, wScan: number, dwFlags: number) =>
    send({ type: 1, u: { ki: { wVk, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } });
  const screen = () => ({
    width: GetSystemMetrics(0) as number,
    height: GetSystemMetrics(1) as number,
  });
  const moveTo = (x: number, y: number) => {
    if (!SetCursorPos(x, y)) throw new AgentError('internal', 'Could not move the mouse pointer');
  };

  function capture(maxWidth: number, maxHeight: number): DesktopFrame {
    const { width: sw, height: sh } = screen();
    const scale = Math.min(1, maxWidth / sw, maxHeight / sh);
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const screenDc = GetDC(null) as unknown;
    if (!screenDc) throw new AgentError('internal', 'Could not read the screen');
    const memDc = CreateCompatibleDC(screenDc) as unknown;
    const bitmap = CreateCompatibleBitmap(screenDc, w, h) as unknown;
    const bgra = Buffer.alloc(w * h * 4);
    try {
      const previous = SelectObject(memDc, bitmap) as unknown;
      SetStretchBltMode(memDc, HALFTONE);
      SetBrushOrgEx(memDc, 0, 0, null);
      const copied: unknown = StretchBlt(
        memDc,
        0,
        0,
        w,
        h,
        screenDc,
        0,
        0,
        sw,
        sh,
        SRCCOPY | CAPTUREBLT,
      );
      SelectObject(memDc, previous);
      if (!copied) throw new AgentError('internal', 'Could not read the screen');
      const info = {
        biSize: 40,
        biWidth: w,
        biHeight: -h, // top-down rows
        biPlanes: 1,
        biBitCount: 32,
        biCompression: 0,
        biSizeImage: 0,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
      };
      if (GetDIBits(memDc, bitmap, 0, h, bgra, info, 0) !== h) {
        throw new AgentError('internal', 'Could not read the screen');
      }
    } finally {
      DeleteObject(bitmap);
      DeleteDC(memDc);
      ReleaseDC(null, screenDc);
    }
    for (let i = 0; i < bgra.length; i += 4) {
      const b = bgra[i] ?? 0;
      bgra[i] = bgra[i + 2] ?? 0;
      bgra[i + 2] = b;
      bgra[i + 3] = 255;
    }
    const encoded = jpeg.encode({ data: bgra, width: w, height: h }, 70);
    const point: { x?: number; y?: number } = {};
    const cursor =
      GetCursorPos(point) && point.x !== undefined && point.y !== undefined
        ? { x: point.x, y: point.y }
        : null;
    return {
      mediaType: 'image/jpeg',
      image: Buffer.from(encoded.data).toString('base64'),
      width: w,
      height: h,
      screenWidth: sw,
      screenHeight: sh,
      cursor,
    };
  }

  return {
    supported: true,
    status() {
      const session = [0];
      ProcessIdToSessionId(GetCurrentProcessId(), session);
      if (session[0] === 0) {
        return Promise.resolve({
          ready: false,
          reason:
            'The agent runs without a desktop (as a service). Start it in a signed-in session.',
        });
      }
      const desktop = OpenInputDesktop(0, false, DESKTOP_SWITCHDESKTOP) as unknown;
      const unlocked = desktop ? (SwitchDesktop(desktop) as boolean) : false;
      if (desktop) CloseDesktop(desktop);
      return Promise.resolve(
        unlocked
          ? { ready: true, reason: null }
          : {
              ready: false,
              reason: 'The computer is locked. Unlock it to let the agent use the desktop.',
            },
      );
    },
    screenshot: (maxWidth, maxHeight) => Promise.resolve().then(() => capture(maxWidth, maxHeight)),
    async act(action) {
      switch (action.action) {
        case 'move':
          moveTo(action.x, action.y);
          return;
        case 'click': {
          moveTo(action.x, action.y);
          const [down, up] = MOUSE[action.button];
          for (let n = action.double ? 2 : 1; n > 0; n--) {
            mouse(down);
            await pause(30);
            mouse(up);
            await pause(30);
          }
          return;
        }
        case 'scroll':
          moveTo(action.x, action.y);
          // One notch is 120; a positive wheel value scrolls up, so "down" is negative.
          mouse(MOUSEEVENTF_WHEEL, -action.amount * 120);
          return;
        case 'type':
          for (const ch of action.text.replace(/\r/g, '')) {
            if (ch === '\n') {
              key(0x0d, 0, 0);
              key(0x0d, 0, KEYEVENTF_KEYUP);
            } else {
              // Characters outside the basic plane are two UTF-16 units, each sent on its own.
              for (let i = 0; i < ch.length; i++) {
                key(0, ch.charCodeAt(i), KEYEVENTF_UNICODE);
                key(0, ch.charCodeAt(i), KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
              }
            }
            await pause(5);
          }
          return;
        case 'key': {
          const strokes = keyStrokes(action.combo);
          for (const k of strokes) key(k.vk, 0, k.ext ? KEYEVENTF_EXTENDEDKEY : 0);
          for (const k of strokes.reverse()) {
            key(k.vk, 0, KEYEVENTF_KEYUP | (k.ext ? KEYEVENTF_EXTENDEDKEY : 0));
          }
          return;
        }
      }
    },
    close() {},
  };
}

// ── A stand-in for tests and platforms without a driver ─────────────────────────────────────

/** A small grey PNG with a light bar: enough for a test to see a screen. */
function testScreen(width: number, height: number): string {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const bar = y > height * 0.05 && y < height * 0.15;
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const v = bar && x > width * 0.03 && x < width * 0.97 ? 235 : 40;
      rows.set([v, v, v + 15], at);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

/**
 * A pretend 1920×1080 screen that remembers what was done to it. Used when the agent is started
 * with ACC_AGENT_DESKTOP_DRIVER=fake (tests only), never otherwise.
 */
export function fakeDesktopDriver(): DesktopDriver & { actions: DesktopAction[]; locked: boolean } {
  const screen = { width: 1920, height: 1080 };
  let cursor = { x: 960, y: 540 };
  const image = testScreen(320, 180);
  return {
    supported: true,
    actions: [],
    locked: false,
    status() {
      return Promise.resolve(
        this.locked
          ? {
              ready: false,
              reason: 'The computer is locked. Unlock it to let the agent use the desktop.',
            }
          : { ready: true, reason: null },
      );
    },
    screenshot(maxWidth, maxHeight) {
      const scale = Math.min(1, maxWidth / screen.width, maxHeight / screen.height);
      return Promise.resolve({
        mediaType: 'image/png',
        image,
        width: Math.round(screen.width * scale),
        height: Math.round(screen.height * scale),
        screenWidth: screen.width,
        screenHeight: screen.height,
        cursor,
      });
    },
    act(action) {
      this.actions.push(action);
      if ('x' in action) cursor = { x: action.x, y: action.y };
      return Promise.resolve();
    },
    close() {},
  };
}

function unsupportedDriver(): DesktopDriver {
  const no = () =>
    Promise.reject(new AgentError('unsupported', 'Desktop control works on Windows only for now.'));
  return {
    supported: false,
    status: () =>
      Promise.resolve({ ready: false, reason: 'Desktop control works on Windows only for now.' }),
    screenshot: no,
    act: no,
    close() {},
  };
}

/**
 * The driver for this computer. The Windows one loads its system libraries on first use, so an
 * agent with desktop control off never touches them.
 */
export function desktopDriver(): DesktopDriver {
  if (process.env.ACC_AGENT_DESKTOP_DRIVER === 'fake') return fakeDesktopDriver();
  if (process.platform !== 'win32') return unsupportedDriver();
  let loaded: Promise<DesktopDriver> | undefined;
  const real = () => (loaded ??= windowsDesktopDriver());
  return {
    supported: true,
    status: () => real().then((d) => d.status()),
    screenshot: (w, h) => real().then((d) => d.screenshot(w, h)),
    act: (a) => real().then((d) => d.act(a)),
    close() {},
  };
}

// ── Handlers ────────────────────────────────────────────────────────────────────────────────

async function readyDesktop(desktop: DesktopContext): Promise<DesktopDriver> {
  if (!desktop.enabled) {
    throw new AgentError(
      'desktop_off',
      'Desktop control is off on this computer. Turn it on there with: acc-agent desktop on',
    );
  }
  if (!desktop.driver.supported) {
    throw new AgentError('unsupported', 'Desktop control works on Windows only for now.');
  }
  const s = await desktop.driver.status();
  if (!s.ready) throw new AgentError('session_locked', s.reason ?? 'The desktop is not available');
  return desktop.driver;
}

export async function desktopStatus(desktop: DesktopContext): Promise<DesktopStatus> {
  if (!desktop.enabled || !desktop.driver.supported) {
    return {
      enabled: desktop.enabled,
      supported: desktop.driver.supported,
      ready: false,
      reason: !desktop.driver.supported
        ? 'Desktop control works on Windows only for now.'
        : 'Desktop control is off on this computer. Turn it on there with: acc-agent desktop on',
    };
  }
  const s = await desktop.driver.status();
  return { enabled: true, supported: true, ready: s.ready, reason: s.reason };
}

export async function desktopScreenshot(
  desktop: DesktopContext,
  params: unknown,
): Promise<DesktopFrame> {
  const p = desktopScreenshotParamsSchema.safeParse(params ?? {});
  if (!p.success) throw new AgentError('bad_request', 'Expected { maxWidth, maxHeight }');
  const driver = await readyDesktop(desktop);
  return driver.screenshot(p.data.maxWidth, p.data.maxHeight);
}

export async function desktopAct(
  desktop: DesktopContext,
  params: unknown,
): Promise<{ done: true }> {
  const a = desktopActionSchema.safeParse(params);
  if (!a.success) {
    throw new AgentError('bad_request', a.error.issues[0]?.message ?? 'Invalid desktop action');
  }
  const driver = await readyDesktop(desktop);
  await driver.act(a.data);
  return { done: true };
}
