import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

/**
 * Argon2id parameters: OWASP minimum recommendation (19 MiB, 2 passes, 1 lane).
 * Stored in each hash, so they can be raised later without breaking existing hashes.
 */
export const PASSWORD_PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

const SALT_BYTES = 16;

interface Argon2Params {
  memory: number;
  passes: number;
  parallelism: number;
  tagLength: number;
}

interface ParsedHash {
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  tag: Buffer;
}

/** Returns a PHC-format string: $argon2id$v=19$m=…,t=…,p=…$<salt>$<hash> (base64, no padding). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await derive(password, salt, PASSWORD_PARAMS);
  const { memory, passes, parallelism } = PASSWORD_PARAMS;
  return [
    '',
    'argon2id',
    'v=19',
    `m=${memory},t=${passes},p=${parallelism}`,
    b64(salt),
    b64(tag),
  ].join('$');
}

/** Constant-time comparison. Returns false (never throws) for malformed stored hashes. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const tag = await derive(password, parsed.salt, {
    memory: parsed.memory,
    passes: parsed.passes,
    parallelism: parsed.parallelism,
    tagLength: parsed.tag.length,
  });
  return tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);
}

function derive(password: string, salt: Buffer, params: Argon2Params): Promise<Buffer> {
  return argon2Async('argon2id', {
    message: Buffer.from(password.normalize('NFKC'), 'utf8'),
    nonce: salt,
    ...params,
  });
}

const B64 = /^[A-Za-z0-9+/]+$/;
const PARAMS = /^m=(\d+),t=(\d+),p=(\d+)$/;

function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  // ['', 'argon2id', 'v=19', 'm=..,t=..,p=..', salt, tag]
  if (parts.length !== 6 || parts[0] !== '' || parts[1] !== 'argon2id' || parts[2] !== 'v=19') {
    return null;
  }
  const params = PARAMS.exec(parts[3] ?? '');
  const salt = parts[4] ?? '';
  const tag = parts[5] ?? '';
  if (!params || !B64.test(salt) || !B64.test(tag)) return null;
  const memory = Number(params[1]);
  const passes = Number(params[2]);
  const parallelism = Number(params[3]);
  // Refuse absurd parameters so a tampered row cannot be used to exhaust memory/CPU.
  if (
    memory < 8 ||
    memory > 262144 ||
    passes < 1 ||
    passes > 10 ||
    parallelism < 1 ||
    parallelism > 16
  ) {
    return null;
  }
  return {
    memory,
    passes,
    parallelism,
    salt: Buffer.from(salt, 'base64'),
    tag: Buffer.from(tag, 'base64'),
  };
}

function b64(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/, '');
}
