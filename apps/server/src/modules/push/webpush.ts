import {
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  type JsonWebKey,
  type KeyObject,
  randomBytes,
  sign,
  createCipheriv,
} from 'node:crypto';

/**
 * Web Push by hand (Phase 11 · M62, TDR 0068), with Node's own crypto and no extra package:
 * - RFC 8291: the message is encrypted for one device (ECDH P-256, HKDF, AES-128-GCM), so the
 *   push service passes on bytes it cannot read;
 * - RFC 8188: the "aes128gcm" content coding (one record);
 * - RFC 8292: VAPID, a short signed token that tells the push service which server sends.
 */

export const b64url = (buf: Uint8Array) => Buffer.from(buf).toString('base64url');
export const fromB64url = (s: string) => Buffer.from(s, 'base64url');

export interface VapidKeys {
  /** The private key as a JWK (also holds the public point). */
  jwk: JsonWebKey;
  /** The public key: the uncompressed point, base64url (what the browser asks for). */
  publicKey: string;
}

/** The public key of a P-256 JWK as the 65-byte uncompressed point. */
function rawPublic(jwk: JsonWebKey): Buffer {
  if (!jwk.x || !jwk.y) throw new Error('not a P-256 key');
  return Buffer.concat([Buffer.from([4]), fromB64url(jwk.x), fromB64url(jwk.y)]);
}

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return vapidKeysFrom(privateKey.export({ format: 'jwk' }));
}

export function vapidKeysFrom(jwk: JsonWebKey): VapidKeys {
  return { jwk, publicKey: b64url(rawPublic(jwk)) };
}

/** A VAPID token (ES256 JWT) for one push service, valid for 12 hours. */
export function vapidToken(
  keys: VapidKeys,
  audience: string,
  subject: string,
  now = Date.now(),
): string {
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(
    Buffer.from(
      JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }),
    ),
  );
  const key: KeyObject = createPrivateKey({ key: keys.jwk, format: 'jwk' });
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${claims}.${b64url(signature)}`;
}

/** The Authorization header of a push request. */
export const vapidAuthorization = (keys: VapidKeys, audience: string, subject: string) =>
  `vapid t=${vapidToken(keys, audience, subject)}, k=${keys.publicKey}`;

/** Checks that a public key is a P-256 point (so a bad subscription fails when it is made). */
export function validDeviceKeys(p256dh: string, auth: string): boolean {
  try {
    const point = fromB64url(p256dh);
    if (point.length !== 65 || point[0] !== 4 || fromB64url(auth).length !== 16) return false;
    createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: b64url(point.subarray(1, 33)),
        y: b64url(point.subarray(33)),
      },
      format: 'jwk',
    });
    return true;
  } catch {
    return false;
  }
}

/** The largest record the content coding allows us to say we use (RFC 8291 §4). */
const RECORD_SIZE = 4096;

/**
 * Encrypts a message for one device (RFC 8291 §3.4): a fresh key pair and salt per message, so
 * two messages never share a key.
 */
export function encryptForDevice(
  plaintext: Uint8Array,
  device: { p256dh: string; auth: string },
  fresh: { ecdh?: ReturnType<typeof createECDH>; salt?: Buffer } = {},
): Buffer {
  const uaPublic = fromB64url(device.p256dh);
  const authSecret = fromB64url(device.auth);
  const ecdh = fresh.ecdh ?? createECDH('prime256v1');
  if (!fresh.ecdh) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fresh.salt ?? randomBytes(16);
  const shared = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
  );

  // One record: the message, then the delimiter of the last record (0x02).
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  if (body.length + 86 > RECORD_SIZE) throw new Error('push message too long');

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/**
 * The push services browsers use. A subscription elsewhere is refused, so the server never
 * posts to an address someone made up (it would otherwise call any URL it is given).
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, Brave, Opera
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, // Safari on iPhone, iPad and Mac
  /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
  /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/, // Edge on Windows
];

export function isPushService(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (url.port === '' || url.port === '443') &&
      PUSH_HOSTS.some((h) => h.test(url.hostname))
    );
  } catch {
    return false;
  }
}
