import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { expect } from 'vitest';
import { b64url, fromB64url } from '../src/modules/push/webpush.js';

/** A device: a P-256 key pair and an auth secret, as a browser makes them. */
export function fakeDevice() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = Buffer.alloc(16, 7);
  return { ecdh, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } };
}

/** What the browser does with a message (RFC 8291 §3.4 and RFC 8188), written out separately. */
export function decryptOnDevice(
  body: Buffer,
  device: { ecdh: ReturnType<typeof createECDH>; keys: { auth: string } },
): string {
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const ciphertext = body.subarray(21 + idLen);
  const shared = device.ecdh.computeSecret(asPublic);
  const info = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    device.ecdh.getPublicKey(),
    asPublic,
  ]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, fromB64url(device.keys.auth), info, 32));
  const cek = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = createDecipheriv('aes-128-gcm', Buffer.from(cek), Buffer.from(nonce));
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  expect(plain.at(-1)).toBe(2); // the last record's delimiter
  return plain.subarray(0, plain.length - 1).toString('utf8');
}
