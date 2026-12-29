import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { AgentErrorCode, AgentRoot } from '@acc/contracts';

/** An error the agent reports to the server with a stable code. */
export class AgentError extends Error {
  constructor(
    readonly code: AgentErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Names that are never listed or read, in any allowed folder: version-control internals,
 * credentials and keys, and dependency folders. Users can add more in the config (`exclude`).
 * Patterns match one path segment; `*` matches any run of characters; matching ignores case.
 */
export const DEFAULT_EXCLUDES = [
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa*',
  'id_ecdsa*',
  'id_ed25519*',
  '.npmrc',
  '.netrc',
  'node_modules',
];

export function compileExcludes(patterns: readonly string[]): (name: string) => boolean {
  const regexes = patterns.map(
    (p) =>
      new RegExp(
        `^${p
          .split('*')
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`,
        'i',
      ),
  );
  return (name) => regexes.some((r) => r.test(name));
}

export interface ResolvedPath {
  /** Real absolute path on disk (symlinks resolved). */
  absolute: string;
  /** Normalised "/"-separated path relative to the root; "" for the root itself. */
  relative: string;
  /** Real absolute path of the root. */
  rootAbsolute: string;
}

/**
 * Resolves (root, relative path) to a real path inside that root, or throws.
 *
 * This is the only way the agent turns a request into a file path. It rejects absolute paths,
 * drive letters and UNC paths, any ".." segment, NUL bytes, excluded names, and — after
 * resolving symlinks and junctions — anything whose real location is outside the root.
 */
export async function resolveInRoot(
  roots: readonly AgentRoot[],
  rootName: string,
  requested: string,
  isExcluded: (name: string) => boolean,
): Promise<ResolvedPath> {
  const root = roots.find((r) => r.name === rootName);
  if (!root) throw new AgentError('unknown_root', `No allowed folder named "${rootName}"`);
  if (requested.includes('\0')) throw new AgentError('bad_request', 'Invalid path');
  if (
    path.posix.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    /^[a-zA-Z]:/.test(requested)
  ) {
    throw new AgentError('outside_root', 'Paths must be relative to an allowed folder');
  }

  const segments = requested.split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) {
    throw new AgentError('outside_root', 'Paths may not leave the allowed folder');
  }
  if (segments.some(isExcluded)) throw new AgentError('excluded', 'This path is excluded');

  const rootReal = await realOrNotFound(root.path, 'The allowed folder no longer exists');
  const absolute = await realOrNotFound(path.join(rootReal, ...segments), 'Not found');

  // A symlink or junction inside the root may point anywhere: check where it really is.
  const fromRoot = path.relative(rootReal, absolute);
  if (!isInside(rootReal, absolute)) {
    throw new AgentError('outside_root', 'This path points outside the allowed folder');
  }
  const realSegments = fromRoot === '' ? [] : fromRoot.split(path.sep);
  if (realSegments.some(isExcluded)) throw new AgentError('excluded', 'This path is excluded');

  return { absolute, relative: segments.join('/'), rootAbsolute: rootReal };
}

/** True when `target` (a real path) is `root` or inside it. */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function realOrNotFound(p: string, message: string): Promise<string> {
  try {
    return await realpath(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new AgentError('not_found', message);
    throw err;
  }
}
