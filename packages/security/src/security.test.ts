import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';
import { generateSessionToken, hashSessionToken } from './token.js';

describe('password hashing', () => {
  it('produces a PHC argon2id string and verifies it', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('wrong horse battery staple', hash)).toBe(false);
  });

  it('salts each hash differently', async () => {
    expect(await hashPassword('same password here')).not.toBe(
      await hashPassword('same password here'),
    );
  });

  it('returns false for malformed or tampered stored hashes instead of throwing', async () => {
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(await verifyPassword('x', '$argon2i$v=19$m=19456,t=2,p=1$AAAA$AAAA')).toBe(false);
    expect(await verifyPassword('x', '$argon2id$v=19$m=99999999,t=2,p=1$AAAA$AAAA')).toBe(false);
  });
});

describe('session tokens', () => {
  it('are 256-bit, url-safe and unique', () => {
    const a = generateSessionToken();
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(generateSessionToken()).not.toBe(a);
  });

  it('hash deterministically to 64 hex chars', () => {
    expect(hashSessionToken('abc')).toBe(hashSessionToken('abc'));
    expect(hashSessionToken('abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});
