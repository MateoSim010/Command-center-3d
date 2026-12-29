import path from 'node:path';
import { parseComputerBlock } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { agentConfigSchema, setPc } from '../src/config.js';
import { AgentError } from '../src/guard.js';
import { createContext, handle, type HandlerContext } from '../src/handlers.js';
import { fakePcDriver, findApp, fold, matchApp, websiteUrl } from '../src/pc.js';

const APPS = [
  { name: 'Spotify', appId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
  { name: 'Microsoft Edge', appId: 'MSEdge' },
  { name: 'Visual Studio Code', appId: 'Microsoft.VisualStudioCode' },
  { name: 'Visual Studio Code - Insiders', appId: 'Microsoft.VisualStudioCode.Insiders' },
  { name: 'Kladblok', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
];

const ROOT = path.resolve('/work/app');

function ctx(enabled = true, driver = fakePcDriver(APPS, ['Inbox - Outlook', 'Spotify Premium'])) {
  const c: HandlerContext = createContext(
    [{ name: 'app', path: ROOT }],
    [],
    [],
    undefined,
    undefined,
    [],
    { enabled, driver },
  );
  return { c, driver };
}

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AgentError);
  expect((err as AgentError).code).toBe(code);
}

describe('quick actions on the local agent (M51)', () => {
  it('are on by default and can be turned off, which refuses every action', async () => {
    expect(agentConfigSchema.parse({}).pc).toBe(true);
    expect(setPc(agentConfigSchema.parse({}), false).pc).toBe(false);
    const { c, driver } = ctx(false);
    await rejects(handle(c, 'pc.act', { action: 'mute' }), 'pc_off');
    expect(driver.pressed).toEqual([]);
  });

  it('opens a Start-menu app by its id, matching the name loosely', async () => {
    const { c, driver } = ctx();
    expect(await handle(c, 'pc.act', { action: 'open_app', target: 'spotify' })).toEqual({
      done: 'Opened Spotify',
    });
    await handle(c, 'pc.act', { action: 'open_app', target: 'Visual Studio Code' });
    expect(driver.opened).toEqual([
      'shell:AppsFolder\\SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
      'shell:AppsFolder\\Microsoft.VisualStudioCode',
    ]);
    await rejects(handle(c, 'pc.act', { action: 'open_app', target: 'Photoshop' }), 'not_found');
  });

  it('opens known folders, allowed folders and existing absolute folders only', async () => {
    const { c, driver } = ctx();
    await handle(c, 'pc.act', { action: 'open_folder', target: 'Downloads' });
    await handle(c, 'pc.act', { action: 'open_folder', target: 'documenten' });
    await handle(c, 'pc.act', { action: 'open_folder', target: "video's" });
    await handle(c, 'pc.act', { action: 'open_folder', target: 'app' });
    const dir = path.resolve('/some/dir');
    await handle(c, 'pc.act', { action: 'open_folder', target: dir });
    expect(driver.opened).toEqual([
      'shell:Downloads',
      'shell:Personal',
      'shell:My Video',
      ROOT,
      dir,
    ]);
    await rejects(handle(c, 'pc.act', { action: 'open_folder', target: 'secret' }), 'not_found');
    await rejects(
      handle(c, 'pc.act', { action: 'open_folder', target: path.resolve('/no/such') }),
      'not_found',
    );
  });

  it('opens websites over http(s) only', async () => {
    const { c, driver } = ctx();
    expect(await handle(c, 'pc.act', { action: 'open_website', target: 'nos.nl' })).toEqual({
      done: 'Opened https://nos.nl/',
    });
    for (const bad of ['file:///C:/Windows', 'javascript:alert(1)', 'ms-settings:', 'hello']) {
      await rejects(handle(c, 'pc.act', { action: 'open_website', target: bad }), 'bad_request');
    }
    expect(driver.opened).toEqual(['https://nos.nl/']);
  });

  it('switches to an open window, and says when there is none', async () => {
    const { c } = ctx();
    expect(await handle(c, 'pc.act', { action: 'focus_window', target: 'outlook' })).toEqual({
      done: 'Switched to Inbox - Outlook',
    });
    await rejects(handle(c, 'pc.act', { action: 'focus_window', target: 'Word' }), 'not_found');
  });

  it('sets the volume with key presses: down to zero, then up', async () => {
    const { c, driver } = ctx();
    expect(await handle(c, 'pc.act', { action: 'volume_set', value: 30 })).toEqual({
      done: 'Volume set to 30%',
    });
    await handle(c, 'pc.act', { action: 'mute' });
    await handle(c, 'pc.act', { action: 'next_track' });
    expect(driver.pressed).toEqual([
      [0xae, 50],
      [0xaf, 15],
      [0xad, 1],
      [0xb0, 1],
    ]);
  });

  it('refuses malformed actions', async () => {
    const { c } = ctx();
    await rejects(handle(c, 'pc.act', { action: 'open_app' }), 'bad_request');
    await rejects(handle(c, 'pc.act', { action: 'volume_set' }), 'bad_request');
    await rejects(handle(c, 'pc.act', { action: 'delete_file', target: 'x' }), 'bad_request');
  });
});

describe('quick-action helpers', () => {
  it('folds names and picks the closest app', () => {
    expect(fold("Video's")).toBe('videos');
    expect(fold('Visual-Studio  Code')).toBe('visual studio code');
    expect(matchApp(APPS, 'edge')?.name).toBe('Microsoft Edge');
    expect(matchApp(APPS, 'visual studio')?.name).toBe('Visual Studio Code');
    expect(matchApp(APPS, '')).toBeNull();
    expect(findApp([{ name: 'Notepad' }], 'kladblok')?.name).toBe('Notepad');
    expect(findApp([{ name: 'Kladblok' }], 'notepad')?.name).toBe('Kladblok');
  });

  it('turns a bare domain into https and rejects other schemes', () => {
    expect(websiteUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(websiteUrl('localhost:5173')).toBeNull();
    expect(websiteUrl('http://localhost:5173')).toBe('http://localhost:5173/');
    expect(websiteUrl('https://user:pw@example.com')).toBeNull();
  });

  it('reads ```computer blocks: one action or up to five', () => {
    expect(parseComputerBlock('{"action":"mute"}')).toEqual([{ action: 'mute' }]);
    expect(
      parseComputerBlock('[{"action":"open_app","target":"Spotify"},{"action":"play_pause"}]'),
    ).toHaveLength(2);
    expect(parseComputerBlock('[]')).toBeNull();
    expect(parseComputerBlock(JSON.stringify(Array(6).fill({ action: 'mute' })))).toBeNull();
    expect(parseComputerBlock('{"action":"open_app"}')).toBeNull();
    expect(parseComputerBlock('not json')).toBeNull();
  });
});
