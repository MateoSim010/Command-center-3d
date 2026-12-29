import { lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { notesCreateParamsSchema, type NotesCreateParams } from '@acc/contracts';
import { AgentError, resolveInRoot } from './guard.js';
import type { HandlerContext } from './handlers.js';

const MAX_SUFFIX = 50;

function requireNotesWrite(ctx: HandlerContext, root: string) {
  if (!ctx.roots.some((r) => r.name === root && r.notesWrite)) {
    throw new AgentError(
      'not_allowed',
      `Saving notes is off for "${root}". Turn it on with: acc-agent notes-write ${root} on`,
    );
  }
}

/**
 * Creates a new Markdown note (M27). Only ever a new file: an existing note keeps its content and
 * the new one gets a number ("Title 2.md"). The folder must be allowed with notes-write on; the
 * target is resolved like every other path, so links cannot lead outside the allowed folder.
 */
export async function notesCreate(ctx: HandlerContext, params: unknown): Promise<{ path: string }> {
  const parsed = notesCreateParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new AgentError('bad_request', 'Expected { root, path, folder?, file, content }');
  }
  const p: NotesCreateParams & { path: string } = parsed.data;
  requireNotesWrite(ctx, p.root);
  if (ctx.isExcluded(p.file) || (p.folder && ctx.isExcluded(p.folder))) {
    throw new AgentError('excluded', 'This name is not allowed');
  }
  let dir = await resolveInRoot(ctx.roots, p.root, p.path, ctx.isExcluded);
  if (p.folder) {
    await mkdir(path.join(dir.absolute, p.folder), { recursive: false }).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    });
    // Resolved again: the folder may be a link, which must stay inside the allowed folder.
    dir = await resolveInRoot(ctx.roots, p.root, `${dir.relative}/${p.folder}`, ctx.isExcluded);
  }
  const stem = p.file.slice(0, -'.md'.length);
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const name = n === 1 ? p.file : `${stem} ${n}.md`;
    const target = path.join(dir.absolute, name);
    if (await lstat(target).catch(() => null)) continue;
    try {
      // "wx": fails instead of replacing a note that appeared in the meantime.
      await writeFile(target, p.content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    return { path: [dir.relative, name].filter(Boolean).join('/') };
  }
  throw new AgentError('conflict', 'Too many notes with this name already');
}
