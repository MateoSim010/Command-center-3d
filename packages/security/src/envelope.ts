import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Envelope encryption (TDR 0006). Each secret is encrypted with its own random 256-bit
 * data key (DEK) using AES-256-GCM; the DEK is itself encrypted ("wrapped") with the
 * master key supplied by a KeyProvider. Only ciphertext and the wrapped DEK are stored.
 */

export interface KeyProvider {
  /** Version recorded with each secret, so keys can be rotated. */
  readonly currentVersion: number;
  wrap(dek: Buffer): Promise<string>;
  unwrap(wrapped: string, version: number): Promise<Buffer>;
}

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
  wrappedDek: string;
  keyVersion: number;
}

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

function encryptWith(key: Buffer, plaintext: Buffer, aad: string) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ciphertext, authTag: cipher.getAuthTag() };
}

function decryptWith(key: Buffer, iv: Buffer, ciphertext: Buffer, authTag: Buffer, aad: string) {
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Master key from configuration (development / single-machine use). Later replaced by an
 * OS keychain or KMS provider behind the same interface.
 */
export class StaticKeyProvider implements KeyProvider {
  readonly currentVersion = 1;
  readonly #key: Buffer;

  constructor(masterKeyBase64: string) {
    const key = Buffer.from(masterKeyBase64, 'base64');
    if (key.length !== 32) throw new Error('MASTER_KEY must be 32 bytes, base64-encoded');
    this.#key = key;
  }

  wrap(dek: Buffer): Promise<string> {
    const { iv, ciphertext, authTag } = encryptWith(this.#key, dek, 'acc:dek:v1');
    return Promise.resolve([iv, authTag, ciphertext].map((b) => b.toString('base64')).join('.'));
  }

  unwrap(wrapped: string, version: number): Promise<Buffer> {
    if (version !== this.currentVersion) {
      return Promise.reject(new Error(`Unknown master key version ${version}`));
    }
    const [iv, authTag, ciphertext] = wrapped.split('.').map((p) => Buffer.from(p, 'base64'));
    if (!iv || !authTag || !ciphertext) return Promise.reject(new Error('Malformed wrapped key'));
    return Promise.resolve(decryptWith(this.#key, iv, ciphertext, authTag, 'acc:dek:v1'));
  }
}

/**
 * @param context Bound into the ciphertext as additional authenticated data (for example
 *   the owner and purpose), so a ciphertext copied to another row fails to decrypt.
 */
export async function encryptSecret(
  keys: KeyProvider,
  plaintext: string,
  context: string,
): Promise<EncryptedSecret> {
  const dek = randomBytes(32);
  try {
    const { iv, ciphertext, authTag } = encryptWith(dek, Buffer.from(plaintext, 'utf8'), context);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      wrappedDek: await keys.wrap(dek),
      keyVersion: keys.currentVersion,
    };
  } finally {
    dek.fill(0);
  }
}

export async function decryptSecret(
  keys: KeyProvider,
  secret: EncryptedSecret,
  context: string,
): Promise<string> {
  const dek = await keys.unwrap(secret.wrappedDek, secret.keyVersion);
  try {
    return decryptWith(
      dek,
      Buffer.from(secret.iv, 'base64'),
      Buffer.from(secret.ciphertext, 'base64'),
      Buffer.from(secret.authTag, 'base64'),
      context,
    ).toString('utf8');
  } finally {
    dek.fill(0);
  }
}
