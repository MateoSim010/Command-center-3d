import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addRoot, agentConfigSchema } from '../src/config.js';
import { compileExcludes, DEFAULT_EXCLUDES, resolveInRoot } from '../src/guard.js';
import { createContext, handle, MAX_READ_BYTES } from '../src/handlers.js';

let base: string;
let vault: string;
let outside: string;
const excluded = compileExcludes(DEFAULT_EXCLUDES);

beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-'));
  vault = path.join(base, 'Vault');
  outside = path.join(base, 'outside');
  await mkdir(path.join(vault, 'Projects', 'Deep'), { recursive: true });
  await mkdir(path.join(vault, '.git'), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(vault, 'Projects', 'Plan.md'), '# Plan\n\nShip [[M6]].\n');
  await writeFile(path.join(vault, 'Projects', 'Deep', 'Note.md'), 'deep');
  await writeFile(path.join(vault, '.env'), 'SECRET=1');
  await writeFile(path.join(vault, 'deploy.PEM'), 'key');
  await writeFile(path.join(vault, '.git', 'config'), '[core]');
  await writeFile(path.join(vault, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]));
  await writeFile(path.join(vault, 'big.md'), Buffer.alloc(MAX_READ_BYTES + 1, 'a'));
  await writeFile(path.join(outside, 'secret.txt'), 'not yours');
  // Links that try to escape. Junctions work without admin rights on Windows.
  await symlink(outside, path.join(vault, 'escape'), 'junction');
  await symlink(path.join(outside, 'secret.txt'), path.join(vault, 'escape.txt')).catch(() => {});
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

const roots = () => [{ name: 'vault', path: vault }];
const resolve = (p: string, root = 'vault') => resolveInRoot(roots(), root, p, excluded);

describe('resolveInRoot', () => {
  it('resolves paths inside the root, with either separator', async () => {
    expect((await resolve('Projects/Plan.md')).relative).toBe('Projects/Plan.md');
    expect((await resolve('Projects\\Deep\\Note.md')).relative).toBe('Projects/Deep/Note.md');
    expect((await resolve('./Projects//Deep/')).relative).toBe('Projects/Deep');
    expect((await resolve('')).relative).toBe('');
    await writeFile(path.join(vault, '..dotdot.md'), 'odd but inside');
    expect((await resolve('..dotdot.md')).relative).toBe('..dotdot.md');
  });

  it.each([
    ['..', 'outside_root'],
    ['../outside/secret.txt', 'outside_root'],
    ['Projects/../../outside', 'outside_root'],
    ['Projects\\..\\..\\outside', 'outside_root'],
    ['/etc/passwd', 'outside_root'],
    ['C:\\Windows\\win.ini', 'outside_root'],
    ['C:relative', 'outside_root'],
    ['\\\\server\\share\\file', 'outside_root'],
    ['Projects/Plan.md\0.txt', 'bad_request'],
    ['.git/config', 'excluded'],
    ['.ENV', 'excluded'],
    ['deploy.pem', 'excluded'],
    ['missing.md', 'not_found'],
  ])('refuses %j (%s)', async (p, code) => {
    await expect(resolve(p)).rejects.toMatchObject({ code });
  });

  it('refuses links whose real location is outside the root', async () => {
    await expect(resolve('escape/secret.txt')).rejects.toMatchObject({ code: 'outside_root' });
    await expect(resolve('escape')).rejects.toMatchObject({ code: 'outside_root' });
  });

  it('refuses unknown roots', async () => {
    await expect(resolve('Plan.md', 'other')).rejects.toMatchObject({ code: 'unknown_root' });
  });
});

describe('handlers', () => {
  const ctx = () => createContext(roots(), ['*.tmp']);

  it('lists a folder without excluded entries, folders first', async () => {
    await writeFile(path.join(vault, 'scratch.tmp'), 'x');
    const result = (await handle(ctx(), 'fs.list', { root: 'vault', path: '' })) as {
      entries: { name: string; kind: string }[];
    };
    const names = result.entries.map((e) => e.name);
    expect(names[0]).toBe('Projects');
    expect(names).toContain('big.md');
    for (const hidden of ['.git', '.env', 'deploy.PEM', 'scratch.tmp', 'escape', 'escape.txt']) {
      expect(names).not.toContain(hidden);
    }
  });

  it('reads text files and refuses binary, large and folder targets', async () => {
    const file = (await handle(ctx(), 'fs.read', { root: 'vault', path: 'Projects/Plan.md' })) as {
      content: string;
    };
    expect(file.content).toContain('Ship [[M6]].');
    await expect(
      handle(ctx(), 'fs.read', { root: 'vault', path: 'image.png' }),
    ).rejects.toMatchObject({ code: 'binary_file' });
    await expect(handle(ctx(), 'fs.read', { root: 'vault', path: 'big.md' })).rejects.toMatchObject(
      {
        code: 'too_large',
      },
    );
    await expect(
      handle(ctx(), 'fs.read', { root: 'vault', path: 'Projects' }),
    ).rejects.toMatchObject({
      code: 'not_a_file',
    });
    await expect(handle(ctx(), 'fs.list', { root: 'vault', path: 'big.md' })).rejects.toMatchObject(
      {
        code: 'not_a_directory',
      },
    );
    await expect(handle(ctx(), 'fs.read', { nope: true })).rejects.toMatchObject({
      code: 'bad_request',
    });
  });
});

describe('fs.walk', () => {
  const ctx = () => createContext(roots());
  type Walk = { files: { path: string }[]; truncated: boolean };

  it('lists matching files recursively, skipping exclusions, ignores and links', async () => {
    await mkdir(path.join(vault, '.obsidian'), { recursive: true });
    await writeFile(path.join(vault, '.obsidian', 'app.md'), 'config');
    const walk = (await handle(ctx(), 'fs.walk', {
      root: 'vault',
      extensions: ['.md'],
      ignore: ['.obsidian'],
    })) as Walk;
    const paths = walk.files.map((f) => f.path);
    expect(paths).toContain('Projects/Plan.md');
    expect(paths).toContain('Projects/Deep/Note.md');
    expect(paths).not.toContain('image.png');
    expect(paths.some((p) => p.startsWith('.obsidian') || p.startsWith('escape'))).toBe(false);
    expect(walk.truncated).toBe(false);
  });

  it('stops at maxFiles and says so', async () => {
    const walk = (await handle(ctx(), 'fs.walk', { root: 'vault', maxFiles: 1 })) as Walk;
    expect(walk.files).toHaveLength(1);
    expect(walk.truncated).toBe(true);
  });

  it('cannot start outside the root', async () => {
    await expect(handle(ctx(), 'fs.walk', { root: 'vault', path: '..' })).rejects.toMatchObject({
      code: 'outside_root',
    });
  });
});

describe('config', () => {
  it('only allows existing folders with valid, unique names', async () => {
    const empty = agentConfigSchema.parse({});
    const one = await addRoot(empty, 'My Vault', vault);
    expect(one.roots[0]?.path).toBe(path.resolve(vault));
    await expect(addRoot(one, 'My Vault', outside)).rejects.toThrow(/already/);
    await expect(addRoot(empty, '../x', outside)).rejects.toThrow(/name/);
    await expect(addRoot(empty, 'missing', path.join(base, 'nope'))).rejects.toThrow(
      /Not a folder/,
    );
  });
});
