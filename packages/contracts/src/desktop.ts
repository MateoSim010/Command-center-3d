import { z } from 'zod';

/**
 * Desktop control (Phase 5 · M26, spec §17 and §16 "Integration methods"): an agent operates
 * apps on the owner's own computer by looking at screenshots and clicking and typing. It is the
 * last resort, after APIs, MCP, command-line tools and files. It works only when the owner turned
 * it on in the agent's config on that computer, only in an unlocked, signed-in session (§10.6:
 * the lock screen is never bypassed), and every step shows in the Live Agent View, where the
 * owner can allow each step, pause, take over or stop.
 */

/** Keys an agent may press, alone or with modifiers ("ctrl+s", "alt+tab", "enter"). */
export const DESKTOP_MODIFIERS = ['ctrl', 'alt', 'shift', 'win'] as const;
export const DESKTOP_KEYS = [
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
] as const;

const MODIFIERS: readonly string[] = DESKTOP_MODIFIERS;
const KEYS: readonly string[] = DESKTOP_KEYS;

/** "ctrl+shift+s": up to three modifiers, then exactly one key, lower case, joined by "+". */
export const keyComboSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(40)
  .refine((combo) => {
    const parts = combo.split('+');
    const key = parts.pop() ?? '';
    return (
      KEYS.includes(key) &&
      parts.length <= 3 &&
      parts.every((p) => MODIFIERS.includes(p)) &&
      new Set(parts).size === parts.length
    );
  }, 'Use a key such as "enter" or "a", optionally with ctrl, alt, shift or win: "ctrl+s"');

/** Screen pixels: the agent's own screen, primary monitor, top-left is 0,0. */
const coordinate = z.number().int().min(0).max(20_000);

/** One action on the desktop, in screen pixels (the server converts from screenshot pixels). */
export const desktopActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('click'),
    x: coordinate,
    y: coordinate,
    button: z.enum(['left', 'right', 'middle']).default('left'),
    double: z.boolean().default(false),
  }),
  z.object({ action: z.literal('move'), x: coordinate, y: coordinate }),
  z.object({ action: z.literal('type'), text: z.string().min(1).max(2000) }),
  z.object({ action: z.literal('key'), combo: keyComboSchema }),
  z.object({
    action: z.literal('scroll'),
    x: coordinate,
    y: coordinate,
    /** Notches; positive scrolls down. */
    amount: z.number().int().min(-20).max(20),
  }),
]);
export type DesktopAction = z.infer<typeof desktopActionSchema>;

export const desktopScreenshotParamsSchema = z.object({
  /** The screenshot is scaled down to fit inside this box (aspect ratio kept). */
  maxWidth: z.number().int().min(320).max(1920).default(1280),
  maxHeight: z.number().int().min(240).max(1200).default(800),
});

/** A screenshot as the agent returns it: JPEG (PNG from the test driver), scaled, with the screen size and the cursor. */
export const desktopFrameSchema = z.object({
  mediaType: z.enum(['image/jpeg', 'image/png']),
  /** Base64. */
  image: z
    .string()
    .min(1)
    .max(3 * 1024 * 1024),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  screenWidth: z.number().int().min(1),
  screenHeight: z.number().int().min(1),
  /** Where the mouse pointer is, in screen pixels; null when it cannot be read. */
  cursor: z.object({ x: z.number().int(), y: z.number().int() }).nullable(),
});
export type DesktopFrame = z.infer<typeof desktopFrameSchema>;

/** Whether this computer can be operated right now, and why not. */
export const desktopStatusSchema = z.object({
  /** Turned on in the agent's config on the computer (`acc-agent desktop on`). */
  enabled: z.boolean(),
  /** This platform has a desktop driver (Windows). */
  supported: z.boolean(),
  /** A signed-in, unlocked session with a screen the agent can see and use. */
  ready: z.boolean(),
  /** Why it is not ready, in plain words. */
  reason: z.string().max(300).nullable(),
});
export type DesktopStatus = z.infer<typeof desktopStatusSchema>;

// ── Sessions (the server's view of a run that operates a desktop) ────────────────────────────

/**
 * step: every action waits until the owner allows it in the Live Agent View (the default).
 * watch: actions run on their own; the owner watches and can pause, take over or stop.
 */
export const DESKTOP_MODES = ['step', 'watch'] as const;
export type DesktopMode = (typeof DESKTOP_MODES)[number];

/**
 * running: the agent may act. waiting: an action waits for the owner's yes (step mode).
 * paused: the owner paused it. takeover: the owner is using the computer; the agent waits.
 */
export const DESKTOP_STATES = ['running', 'waiting', 'paused', 'takeover'] as const;
export type DesktopState = (typeof DESKTOP_STATES)[number];

const point = z.object({ x: z.number(), y: z.number() });

/** An action of the agent as the owner sees it: in words, and where on the screenshot. */
export const desktopStepSchema = z.object({
  tool: z.string(),
  summary: z.string(),
  /** Where it acts, as a fraction (0–1) of the screenshot's width and height. */
  target: point.nullable(),
  at: z.iso.datetime(),
});
export type DesktopStep = z.infer<typeof desktopStepSchema>;

export const desktopSessionSchema = z.object({
  runId: z.uuid(),
  agentName: z.string(),
  task: z.string(),
  deviceId: z.uuid(),
  deviceName: z.string(),
  mode: z.enum(DESKTOP_MODES),
  state: z.enum(DESKTOP_STATES),
  /** The action waiting for the owner's yes, in step mode. */
  pending: desktopStepSchema.nullable(),
  /** The last action carried out. */
  last: desktopStepSchema.nullable(),
  /** The latest screenshot (fetched separately); only the latest is kept, in memory. */
  frame: z
    .object({
      at: z.iso.datetime(),
      width: z.number().int(),
      height: z.number().int(),
      /** The mouse pointer, as a fraction (0–1) of the screenshot. */
      cursor: point.nullable(),
    })
    .nullable(),
  /** What the agent said it is doing, last. */
  narration: z.string().nullable(),
  startedAt: z.iso.datetime(),
});
export type DesktopSession = z.infer<typeof desktopSessionSchema>;

export const listDesktopSessionsResponseSchema = z.object({
  sessions: z.array(desktopSessionSchema),
});
export const desktopSessionResponseSchema = z.object({ session: desktopSessionSchema });

export const DESKTOP_CONTROLS = [
  'pause',
  'resume',
  'takeover',
  'giveback',
  'allow',
  'skip',
  'mode',
] as const;
export type DesktopControl = (typeof DESKTOP_CONTROLS)[number];

export const desktopControlRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['pause', 'resume', 'takeover', 'giveback', 'allow', 'skip']) }),
  z.object({ action: z.literal('mode'), mode: z.enum(DESKTOP_MODES) }),
]);
export type DesktopControlRequest = z.infer<typeof desktopControlRequestSchema>;
