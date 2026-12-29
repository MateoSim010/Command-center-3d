import { execFile } from 'node:child_process';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { AgentError } from './guard.js';
import type { KnownFolder, PcDriver } from './pc.js';

/**
 * Quick actions on macOS (TDR 0057). Two programs of the system do the work, always by their full
 * path and without a shell: `open` for apps, folders and websites, and `osascript` for the
 * volume and for finding a running app. The scripts are fixed; a name or number from a request
 * reaches them only as an argument, after `--` so it is never read as an option.
 */

/** Runs a program with these arguments and gives its output. Tests pass their own. */
export type RunProgram = (file: string, args: string[]) => Promise<string>;

const run: RunProgram = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 1 << 20 }, (err, stdout) =>
      err ? reject(new Error(err.message)) : resolve(stdout),
    );
  });

const OPEN = '/usr/bin/open';
const OSASCRIPT = '/usr/bin/osascript';

const FINDER = '/System/Library/CoreServices/Finder.app';

const appFolders = () => [
  '/Applications',
  '/System/Applications',
  '/System/Applications/Utilities',
  path.join(homedir(), 'Applications'),
];

/**
 * The apps in these folders and one folder deeper (such as /Applications/Utilities), by the name
 * of their bundle. A folder that is missing or closed is left out.
 */
export async function listMacApps(
  folders: readonly string[],
): Promise<{ name: string; appId: string }[]> {
  const found = new Map<string, string>();
  const look = async (folder: string, deeper: boolean): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(folder, e.name);
      if (e.name.endsWith('.app')) {
        const name = e.name.slice(0, -'.app'.length);
        if (!found.has(name)) found.set(name, full);
      } else if (deeper && e.isDirectory()) {
        await look(full, false);
      }
    }
  };
  for (const folder of folders) await look(folder, true);
  return [...found].map(([name, appId]) => ({ name, appId }));
}

const BUNDLES = /\.(app|pkg|mpkg|bundle|prefpane|workflow|action|saver|plugin|kext|scptd)$/i;

/**
 * On a Mac a program is a folder too (a bundle), and opening one starts it. Such folders, and
 * links to them, are not opened as a folder: apps only open by name, from the app folders.
 */
export async function isPlainFolder(p: string): Promise<boolean> {
  try {
    const real = await realpath(p);
    if (!(await stat(real)).isDirectory()) return false;
    if (BUNDLES.test(real)) return false;
    return !(await stat(path.join(real, 'Contents')).catch(() => null));
  } catch {
    return false;
  }
}

const HOME_FOLDERS: Record<KnownFolder, string> = {
  downloads: 'Downloads',
  documents: 'Documents',
  desktop: 'Desktop',
  pictures: 'Pictures',
  music: 'Music',
  videos: 'Movies',
  home: '',
  bin: '.Trash',
};

/** The name and place of a running app whose name contains the argument; an exact name wins. */
const FIND_RUNNING = `
ObjC.import('AppKit');
function run(argv) {
  const want = argv[0].toLowerCase();
  const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  let hit = null;
  for (let i = 0; i < Number(apps.count); i++) {
    const app = apps.objectAtIndex(i);
    if (Number(app.activationPolicy) !== 0 || app.bundleURL.isNil()) continue;
    const name = ObjC.unwrap(app.localizedName) || '';
    const found = { name, path: ObjC.unwrap(app.bundleURL.path) };
    if (name.toLowerCase() === want) return JSON.stringify(found);
    if (!hit && name.toLowerCase().includes(want)) hit = found;
  }
  return hit ? JSON.stringify(hit) : '';
}`;

const SET_VOLUME = `on run argv
  set volume output volume ((item 1 of argv) as integer)
end run`;

const CHANGE_VOLUME = `on run argv
  set volume output volume ((output volume of (get volume settings)) + ((item 1 of argv) as integer))
end run`;

const TOGGLE_MUTE = 'set volume output muted (not (output muted of (get volume settings)))';

const APPS_TTL = 5 * 60_000;
const VOLUME_STEP = 10;

export function macPcDriver(deps: { run?: RunProgram; folders?: string[] } = {}): PcDriver {
  const exec = deps.run ?? run;
  let cache: { at: number; apps: { name: string; appId: string }[] } | null = null;

  const open = async (...args: string[]) => {
    await exec(OPEN, args);
  };
  const script = (source: string, ...args: string[]) =>
    exec(OSASCRIPT, ['-e', source, '--', ...args]);

  return {
    supported: true,
    async startApps() {
      if (cache && Date.now() - cache.at < APPS_TTL) return cache.apps;
      const apps = await listMacApps(deps.folders ?? appFolders());
      apps.push({ name: 'Finder', appId: FINDER });
      cache = { at: Date.now(), apps };
      return apps;
    },
    openApp: (appId) => open('-a', appId),
    openKnownFolder: (folder) => open(path.join(homedir(), HOME_FOLDERS[folder])),
    open: (target) => open(target),
    async focus(title) {
      const out = (
        await exec(OSASCRIPT, ['-l', 'JavaScript', '-e', FIND_RUNNING, '--', title])
      ).trim();
      if (!out) return null;
      const app = JSON.parse(out) as { name: string; path: string };
      await open('-a', app.path);
      return app.name;
    },
    async setVolume(value) {
      await script(SET_VOLUME, String(value));
    },
    async press(key) {
      switch (key) {
        case 'volume_up':
          await script(CHANGE_VOLUME, String(VOLUME_STEP));
          return;
        case 'volume_down':
          await script(CHANGE_VOLUME, String(-VOLUME_STEP));
          return;
        case 'mute':
          await script(TOGGLE_MUTE);
          return;
        default:
          throw new AgentError('unsupported', 'Music keys do not work on a Mac yet.');
      }
    },
    isDirectory: isPlainFolder,
  };
}
