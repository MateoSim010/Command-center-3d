import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentConfigSchema, setNotesWrite } from '../src/config.js';
import { AgentError } from '../src/guard.js';
import { createContext, handle, type HandlerContext } from '../src/handlers.js';

let base: string;
let vault: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-notes-'));
  vault = path.join(base, 'Vault');
  await mkdir(path.join(vault, 'Projects'), { recursive: true });
  await writeFile(path.join(vault, 'Projects', 'Existing.md'), 'keep me');
  await mkdir(path.join(base, 'outside'));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const ctx = (notesWrite = true): HandlerContext =>
  createContext([{ name: 'vault', path: vault, ...(notesWrite ? { notesWrite } : {}) }]);

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AgentError);
  expect((err as AgentError).code).toBe(code);
}

const create = (c: HandlerContext, params: Record<string, unknown>) =>
  handle(c, 'notes.create', { root: 'vault', path: 'Projects', content: '# Note\n', ...params });

describe('saving new notes on the local agent', () => {
  it('creates a note in a new folder, and never replaces one', async () => {
    const c = ctx();
    expect(await create(c, { folder: 'Research', file: '2026-12-23 Bees.md' })).toEqual({
      path: 'Projects/Research/2026-12-23 Bees.md',
    });
    expect(
      await create(c, { folder: 'Research', file: '2026-12-23 Bees.md', content: 'two' }),
    ).toEqual({
      path: 'Projects/Research/2026-12-23 Bees 2.md',
    });
    expect(
      await readFile(path.join(vault, 'Projects', 'Research', '2026-12-23 Bees.md'), 'utf8'),
    ).toBe('# Note\n');
    expect(await create(c, { file: 'Existing.md', content: 'new' })).toEqual({
      path: 'Projects/Existing 2.md',
    });
    expect(await readFile(path.join(vault, 'Projects', 'Existing.md'), 'utf8')).toBe('keep me');
  });

  it('is off unless the folder allows it', async () => {
    await rejects(create(ctx(false), { file: 'A.md' }), 'not_allowed');
  });

  it('refuses names that are not plain Markdown notes, and paths outside the folder', async () => {
    const c = ctx();
    await rejects(create(c, { file: 'run.sh' }), 'bad_request');
    await rejects(create(c, { file: '../escape.md' }), 'bad_request');
    await rejects(create(c, { file: '.hidden.md' }), 'bad_request');
    await rejects(create(c, { folder: '../out', file: 'A.md' }), 'bad_request');
    await rejects(create(c, { path: '../outside', file: 'A.md' }), 'outside_root');
    await rejects(create(c, { file: '.env.md' }), 'bad_request');
  });

  it('does not follow a folder link out of the allowed folder', async () => {
    try {
      await symlink(
        path.join(base, 'outside'),
        path.join(vault, 'Projects', 'Research'),
        'junction',
      );
    } catch {
      return; // Links need extra rights on some Windows machines.
    }
    await rejects(create(ctx(), { folder: 'Research', file: 'A.md' }), 'outside_root');
    expect(await readdir(path.join(base, 'outside'))).toEqual([]);
  });

  it('turns on and off per folder in the config', () => {
    const config = agentConfigSchema.parse({ roots: [{ name: 'vault', path: vault }] });
    const on = setNotesWrite(config, 'vault', true);
    expect(on.roots[0]?.notesWrite).toBe(true);
    expect(setNotesWrite(on, 'vault', false).roots[0]).not.toHaveProperty('notesWrite');
    expect(() => setNotesWrite(config, 'nope', true)).toThrow(/No allowed folder/);
  });
});
