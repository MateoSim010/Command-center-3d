import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentRoot,
  type ComputerAction,
  computerActionSchema,
  type PcActResult,
} from '@acc/contracts';
import { AgentError } from './guard.js';

/**
 * Quick actions on this computer (Phase 9 · M51, TDR 0057): open an app from the Start menu, a
 * folder, or a website; switch to a window; volume and media keys. On unless the owner turned
 * them off here (`acc-agent pc off`). Nothing runs through a command line the request can
 * shape: apps launch by their Start-menu id, folders and websites through Explorer, and window
 * titles reach PowerShell only as an environment variable.
 */
export interface PcDriver {
  readonly supported: boolean;
  /** The apps in the Start menu: display name and AppUserModelID. */
  startApps(): Promise<{ name: string; appId: string }[]>;
  /** Opens a Start-menu app, folder, shell folder or URL through Explorer. */
  open(target: string): Promise<void>;
  /** Brings a window to the front; its title, or null when none matches. */
  focus(title: string): Promise<string | null>;
  /** Presses a virtual key a number of times. */
  press(vk: number, times: number): Promise<void>;
  isDirectory(p: string): Promise<boolean>;
}

export interface PcContext {
  enabled: boolean;
  driver: PcDriver;
  roots: readonly AgentRoot[];
}

const VK = {
  mute: 0xad,
  volumeDown: 0xae,
  volumeUp: 0xaf,
  next: 0xb0,
  previous: 0xb1,
  playPause: 0xb3,
} as const;

/** Windows changes the volume 2% per key press. */
const VOLUME_STEP = 2;

/** Folder names the owner may say, in English and Dutch, mapped to Explorer's shell folders. */
const KNOWN_FOLDERS: Record<string, { shell: string; label: string }> = {};
for (const [names, shell, label] of [
  [['downloads', 'download', 'gedownload'], 'shell:Downloads', 'Downloads'],
  [['documents', 'documenten', 'docs', 'mijn documenten'], 'shell:Personal', 'Documents'],
  [['desktop', 'bureaublad'], 'shell:Desktop', 'Desktop'],
  [['pictures', 'afbeeldingen', 'fotos', 'photos', 'images'], 'shell:My Pictures', 'Pictures'],
  [['music', 'muziek'], 'shell:My Music', 'Music'],
  [['videos', 'video', 'videos'], 'shell:My Video', 'Videos'],
  [['home', 'thuismap', 'gebruikersmap', 'user folder'], 'shell:Profile', 'Home'],
  [['recycle bin', 'prullenbak'], 'shell:RecycleBinFolder', 'Recycle Bin'],
] as const) {
  for (const n of names) KNOWN_FOLDERS[fold(n)] = { shell, label };
}

/** Lower case, no accents, no punctuation: "Video's" and "videos" match. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The best Start-menu match for a name: exact, then starts-with, then contains (shortest). */
export function matchApp<T extends { name: string }>(apps: readonly T[], name: string): T | null {
  const want = fold(name);
  if (!want) return null;
  const folded = apps.map((a) => ({ app: a, f: fold(a.name) }));
  const exact = folded.find((a) => a.f === want);
  if (exact) return exact.app;
  const byLength = (list: typeof folded) =>
    list.sort((a, b) => a.f.length - b.f.length)[0]?.app ?? null;
  const starts = folded.filter((a) => a.f.startsWith(`${want} `) || a.f.startsWith(want));
  if (starts.length > 0) return byLength(starts);
  const words = folded.filter((a) => ` ${a.f} `.includes(` ${want} `));
  if (words.length > 0) return byLength(words);
  return null;
}

/** Names in the other language for common Windows apps, tried when the name itself is not found. */
const APP_ALIASES: Record<string, string[]> = {
  kladblok: ['notepad'],
  notepad: ['kladblok'],
  rekenmachine: ['calculator'],
  calculator: ['rekenmachine'],
  instellingen: ['settings'],
  settings: ['instellingen'],
  verkenner: ['file explorer', 'explorer'],
  explorer: ['verkenner'],
  'file explorer': ['verkenner'],
  knipprogramma: ['snipping tool'],
  'snipping tool': ['knipprogramma'],
  terminal: ['windows terminal', 'terminal'],
  agenda: ['calendar', 'outlook'],
  browser: ['microsoft edge', 'google chrome', 'firefox'],
};

/** matchApp, then the names in APP_ALIASES. */
export function findApp<T extends { name: string }>(apps: readonly T[], name: string): T | null {
  const direct = matchApp(apps, name);
  if (direct) return direct;
  for (const alias of APP_ALIASES[fold(name)] ?? []) {
    const hit = matchApp(apps, alias);
    if (hit) return hit;
  }
  return null;
}

/** A website the owner named: http(s) only; "nos.nl" becomes "https://nos.nl/". */
export function websiteUrl(target: string): string | null {
  const t = target.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
  return url.href;
}

async function openFolder(ctx: PcContext, target: string): Promise<string> {
  const known = KNOWN_FOLDERS[fold(target)];
  if (known) {
    await ctx.driver.open(known.shell);
    return `Opened ${known.label}`;
  }
  const root = ctx.roots.find((r) => fold(r.name) === fold(target));
  if (root) {
    await ctx.driver.open(root.path);
    return `Opened ${root.name}`;
  }
  if (path.isAbsolute(target) && (await ctx.driver.isDirectory(target))) {
    const dir = path.resolve(target);
    await ctx.driver.open(dir);
    return `Opened ${dir}`;
  }
  throw new AgentError(
    'not_found',
    `No folder called "${target}". Try Downloads, Documents, Desktop, an allowed folder or a full path.`,
  );
}

export async function pcAct(ctx: PcContext, params: unknown): Promise<PcActResult> {
  if (!ctx.enabled) {
    throw new AgentError(
      'pc_off',
      'Quick actions are off on this computer. Turn them on with: acc-agent pc on',
    );
  }
  const parsed = computerActionSchema.safeParse(params);
  if (!parsed.success) throw new AgentError('bad_request', 'Not a valid action');
  const a: ComputerAction = parsed.data;
  if (!ctx.driver.supported) {
    throw new AgentError('unsupported', 'Quick actions work on Windows only for now.');
  }
  const target = a.target ?? '';
  switch (a.action) {
    case 'open_app': {
      const app = findApp(await ctx.driver.startApps(), target);
      if (!app) throw new AgentError('not_found', `No app called "${target}" in the Start menu.`);
      await ctx.driver.open(`shell:AppsFolder\\${app.appId}`);
      return { done: `Opened ${app.name}` };
    }
    case 'open_folder':
      return { done: await openFolder(ctx, target) };
    case 'open_website': {
      const url = websiteUrl(target);
      if (!url) throw new AgentError('bad_request', `"${target}" is not a website address.`);
      await ctx.driver.open(url);
      return { done: `Opened ${url}` };
    }
    case 'focus_window': {
      const title = await ctx.driver.focus(target);
      if (!title) throw new AgentError('not_found', `No open window called "${target}".`);
      return { done: `Switched to ${title}` };
    }
    case 'volume_set': {
      const value = a.value ?? 0;
      // Down to zero first, then up: Windows offers no "set" key.
      await ctx.driver.press(VK.volumeDown, 100 / VOLUME_STEP);
      await ctx.driver.press(VK.volumeUp, Math.round(value / VOLUME_STEP));
      return { done: `Volume set to ${value}%` };
    }
    case 'volume_up':
      await ctx.driver.press(VK.volumeUp, 5);
      return { done: 'Volume up' };
    case 'volume_down':
      await ctx.driver.press(VK.volumeDown, 5);
      return { done: 'Volume down' };
    case 'mute':
      await ctx.driver.press(VK.mute, 1);
      return { done: 'Sound muted or unmuted' };
    case 'play_pause':
      await ctx.driver.press(VK.playPause, 1);
      return { done: 'Play/pause' };
    case 'next_track':
      await ctx.driver.press(VK.next, 1);
      return { done: 'Next track' };
    case 'previous_track':
      await ctx.driver.press(VK.previous, 1);
      return { done: 'Previous track' };
  }
}

// ── The Windows driver ──────────────────────────────────────────────────────────────────────

function powershell(script: string, env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 15_000, env: { ...process.env, ...env }, maxBuffer: 8 << 20 },
      (err, stdout) => (err ? reject(new Error(err.message)) : resolve(stdout)),
    );
  });
}

const START_APPS_TTL = 5 * 60_000;

/** Finds a window whose title contains ACC_TITLE (or whose program is called that). */
const FOCUS_SCRIPT = `
$t = $env:ACC_TITLE
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like "*$t*" -or $_.ProcessName -eq $t) } | Select-Object -First 1
if ($p -and (New-Object -ComObject WScript.Shell).AppActivate($p.Id)) { [Console]::Out.Write($p.MainWindowTitle) }
`;

export function windowsPcDriver(): PcDriver {
  let cache: { at: number; apps: { name: string; appId: string }[] } | null = null;
  let keys: ((vk: number, times: number) => void) | null = null;

  async function loadKeys() {
    if (keys) return keys;
    const koffi = (await import('koffi')).default;
    const user32 = koffi.load('user32.dll');
    const keybd = user32.func(
      'void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)',
    );
    const EXTENDED = 0x1;
    const KEYUP = 0x2;
    keys = (vk, times) => {
      for (let i = 0; i < times; i++) {
        keybd(vk, 0, EXTENDED, 0);
        keybd(vk, 0, EXTENDED | KEYUP, 0);
      }
    };
    return keys;
  }

  return {
    supported: true,
    async startApps() {
      if (cache && Date.now() - cache.at < START_APPS_TTL) return cache.apps;
      const out = await powershell(
        '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress',
      );
      const raw: unknown = out.trim() ? JSON.parse(out) : [];
      const list = (Array.isArray(raw) ? raw : [raw]) as { Name?: unknown; AppID?: unknown }[];
      const apps = list
        .filter((a) => typeof a.Name === 'string' && typeof a.AppID === 'string')
        .map((a) => ({ name: a.Name as string, appId: a.AppID as string }));
      cache = { at: Date.now(), apps };
      return apps;
    },
    open(target) {
      return new Promise((resolve, reject) => {
        // Explorer opens apps, folders and URLs the way a double-click would. No shell.
        const child = spawn('explorer.exe', [target], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    },
    async focus(title) {
      const out = await powershell(FOCUS_SCRIPT, { ACC_TITLE: title.replace(/[*?[\]`]/g, '') });
      return out.trim() || null;
    },
    async press(vk, times) {
      (await loadKeys())(vk, times);
    },
    async isDirectory(p) {
      try {
        return (await stat(p)).isDirectory();
      } catch {
        return false;
      }
    },
  };
}

function unsupportedPcDriver(): PcDriver {
  const no = () =>
    Promise.reject(new AgentError('unsupported', 'Quick actions work on Windows only for now.'));
  return {
    supported: false,
    startApps: no,
    open: no,
    focus: no,
    press: no,
    isDirectory: () => Promise.resolve(false),
  };
}

export function pcDriver(): PcDriver {
  return process.platform === 'win32' ? windowsPcDriver() : unsupportedPcDriver();
}

/** For tests: records what it was asked to do. */
export function fakePcDriver(
  apps: { name: string; appId: string }[] = [],
  windows: string[] = [],
): PcDriver & { opened: string[]; pressed: [number, number][] } {
  const opened: string[] = [];
  const pressed: [number, number][] = [];
  return {
    supported: true,
    opened,
    pressed,
    startApps: () => Promise.resolve(apps),
    open: (t) => {
      opened.push(t);
      return Promise.resolve();
    },
    focus: (t) =>
      Promise.resolve(windows.find((w) => w.toLowerCase().includes(t.toLowerCase())) ?? null),
    press: (vk, times) => {
      pressed.push([vk, times]);
      return Promise.resolve();
    },
    isDirectory: (p) => Promise.resolve(p === path.resolve(p) && p.endsWith('dir')),
  };
}
