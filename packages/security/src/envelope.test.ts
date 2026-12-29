import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, StaticKeyProvider } from './envelope.js';

const keys = new StaticKeyProvider(randomBytes(32).toString('base64'));

describe('envelope encryption', () => {
  it('round-trips a secret and never stores the plaintext', async () => {
    const enc = await encryptSecret(keys, 'sk-ant-secret-value', 'owner:1:anthropic');
    expect(JSON.stringify(enc)).not.toContain('sk-ant-secret-value');
    expect(await decryptSecret(keys, enc, 'owner:1:anthropic')).toBe('sk-ant-secret-value');
  });

  it('uses a fresh data key and IV each time', async () => {
    const a = await encryptSecret(keys, 'same', 'ctx');
    const b = await encryptSecret(keys, 'same', 'ctx');
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.wrappedDek).not.toBe(b.wrappedDek);
  });

  it('fails if the context (AAD) differs: ciphertext cannot be moved to another row', async () => {
    const enc = await encryptSecret(keys, 'value', 'owner:1');
    await expect(decryptSecret(keys, enc, 'owner:2')).rejects.toThrow();
  });

  it('fails on tampered ciphertext', async () => {
    const enc = await encryptSecret(keys, 'value', 'ctx');
    const flipped = Buffer.from(enc.ciphertext, 'base64');
    flipped[0] = (flipped[0] ?? 0) ^ 0xff;
    await expect(
      decryptSecret(keys, { ...enc, ciphertext: flipped.toString('base64') }, 'ctx'),
    ).rejects.toThrow();
  });

  it('fails with a different master key', async () => {
    const enc = await encryptSecret(keys, 'value', 'ctx');
    const other = new StaticKeyProvider(randomBytes(32).toString('base64'));
    await expect(decryptSecret(other, enc, 'ctx')).rejects.toThrow();
  });

  it('rejects master keys that are not 32 bytes', () => {
    expect(() => new StaticKeyProvider(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
