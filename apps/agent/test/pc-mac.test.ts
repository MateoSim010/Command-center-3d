import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '../src/guard.js';
import { pcAct } from '../src/pc.js';
import { isPlainFolder, listMacApps, macPcDriver, type RunProgram } from '../src/pc-mac.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'acc-mac-'));
  for (const app of ['Spotify.app', 'Safari.app', 'Utilities/Terminal.app']) {
    await mkdir(path.join(dir, app, 'Contents'), { recursive: true });
  }
  await mkdir(path.join(dir, 'Deep/er/Hidden.app'), { recursive: true });
  await writeFile(path.join(dir, 'notes.txt'), '');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function mac(answer: (file: string, args: string[]) => string = () => '') {
  const calls: string[][] = [];
  const run: RunProgram = (file, args) => {
    calls.push([file, ...args]);
    return Promise.resolve(answer(file, args));
  };
  const driver = macPcDriver({ run, folders: [dir] });
  const act = (params: unknown) => pcAct({ enabled: true, driver, roots: [] }, params);
  return { act, calls };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof AgentError ? e.code : e),
  );

describe('quick actions on macOS', () => {
  it('finds apps in the app folders and one folder deeper', async () => {
    const names = (await listMacApps([dir, path.join(dir, 'missing')])).map((a) => a.name);
    expect(names.sort()).toEqual(['Safari', 'Spotify', 'Terminal']);
  });

  it('opens an app by its place on disk, also by its Windows or Dutch name', async () => {
    const { act, calls } = mac();
    expect(await act({ action: 'open_app', target: 'spotify' })).toEqual({
      done: 'Opened Spotify',
    });
    expect(await act({ action: 'open_app', target: 'verkenner' })).toEqual({
      done: 'Opened Finder',
    });
    expect(calls).toEqual([
      ['/usr/bin/open', '-a', path.join(dir, 'Spotify.app')],
      ['/usr/bin/open', '-a', '/System/Library/CoreServices/Finder.app'],
    ]);
    expect(await code(act({ action: 'open_app', target: 'Photoshop' }))).toBe('not_found');
  });

  it('opens folders and websites, never a program as a folder', async () => {
    const { act, calls } = mac();
    await act({ action: 'open_folder', target: 'Downloads' });
    await act({ action: 'open_folder', target: "video's" });
    await act({ action: 'open_folder', target: path.join(dir, 'Utilities') });
    await act({ action: 'open_website', target: 'nos.nl' });
    expect(calls).toEqual([
      ['/usr/bin/open', path.join(homedir(), 'Downloads')],
      ['/usr/bin/open', path.join(homedir(), 'Movies')],
      ['/usr/bin/open', path.join(dir, 'Utilities')],
      ['/usr/bin/open', 'https://nos.nl/'],
    ]);
    const app = path.join(dir, 'Spotify.app');
    expect(await code(act({ action: 'open_folder', target: app }))).toBe('not_found');
    expect(await code(act({ action: 'open_website', target: 'file:///etc' }))).toBe('bad_request');
    expect(calls).toHaveLength(4);
  });

  it('sees through a link to a program, and a program without its extension', async () => {
    // A junction needs no special rights on Windows, where these tests run too.
    const link = path.join(dir, 'looks-like-a-folder');
    await symlink(path.join(dir, 'Spotify.app'), link, 'junction');
    await mkdir(path.join(dir, 'Bundle/Contents'), { recursive: true });
    expect(await isPlainFolder(link)).toBe(false);
    expect(await isPlainFolder(path.join(dir, 'Bundle'))).toBe(false);
    expect(await isPlainFolder(path.join(dir, 'notes.txt'))).toBe(false);
    expect(await isPlainFolder(path.join(dir, 'Utilities'))).toBe(true);
    await mkdir(path.join(dir, 'site.v2'));
    expect(await isPlainFolder(path.join(dir, 'site.v2'))).toBe(true);
  });

  it('switches to a running app; the name is an argument, never part of the script', async () => {
    const name = `Mail" & (do shell script "id") & "`;
    const { act, calls } = mac((file, args) =>
      file.endsWith('osascript') && args.at(-1) === 'mail'
        ? JSON.stringify({ name: 'Mail', path: '/System/Applications/Mail.app' })
        : '',
    );
    expect(await act({ action: 'focus_window', target: 'mail' })).toEqual({
      done: 'Switched to Mail',
    });
    expect(calls[1]).toEqual(['/usr/bin/open', '-a', '/System/Applications/Mail.app']);
    expect(await code(act({ action: 'focus_window', target: name }))).toBe('not_found');
    expect(calls[2]!.at(-1)).toBe(name);
    expect(calls[2]!.slice(0, -1).join('\n')).not.toContain('do shell script');
  });

  it('sets the volume; music keys say that they do not work yet', async () => {
    const { act, calls } = mac();
    expect(await act({ action: 'volume_set', value: 30 })).toEqual({ done: 'Volume set to 30%' });
    expect(calls[0]!.at(-1)).toBe('30');
    await act({ action: 'volume_down' });
    expect(calls[1]!.slice(-2)).toEqual(['--', '-10']);
    expect(await code(act({ action: 'next_track' }))).toBe('unsupported');
  });
});

// The parts that the tests above replace, on a real Mac (CI runs one).
describe.skipIf(process.platform !== 'darwin')('on a real Mac', () => {
  const act = (params: unknown) =>
    pcAct({ enabled: true, driver: macPcDriver(), roots: [] }, params);

  it('opens an app, and switches to it once it runs', async () => {
    expect(await act({ action: 'open_app', target: 'rekenmachine' })).toEqual({
      done: 'Opened Calculator',
    });
    await expect
      .poll(() => act({ action: 'focus_window', target: 'calc' }).catch(() => null), {
        timeout: 20_000,
        interval: 1000,
      })
      .toEqual({ done: 'Switched to Calculator' });
    expect(await code(act({ action: 'focus_window', target: 'no such app' }))).toBe('not_found');
  }, 60_000);

  it('opens a folder and runs the volume scripts', async () => {
    expect(await act({ action: 'open_folder', target: 'home' })).toEqual({ done: 'Opened Home' });
    expect(await act({ action: 'volume_set', value: 30 })).toEqual({ done: 'Volume set to 30%' });
    expect(await act({ action: 'volume_down' })).toEqual({ done: 'Volume down' });
    expect(await act({ action: 'mute' })).toEqual({ done: 'Sound muted or unmuted' });
  }, 60_000);
});
