import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random token for the session cookie. Only its hash is stored. */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 hex digest used as the session id in the database. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
