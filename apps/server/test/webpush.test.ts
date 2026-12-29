import { createECDH, createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  b64url,
  encryptForDevice,
  fromB64url,
  generateVapidKeys,
  isPushService,
  validDeviceKeys,
  vapidToken,
} from '../src/modules/push/webpush.js';
import { decryptOnDevice, fakeDevice } from './push-device.js';

describe('Web Push (M62)', () => {
  it('encrypts exactly as the example in RFC 8291 (appendix A)', () => {
    const asEcdh = createECDH('prime256v1');
    asEcdh.setPrivateKey(fromB64url('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
    const body = encryptForDevice(
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      { ecdh: asEcdh, salt: fromB64url('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    expect(b64url(body)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('a device can read what was encrypted for it, and every message has its own key', () => {
    const device = fakeDevice();
    const text = JSON.stringify({ title: 'Faktura — Plaćeno ✓', body: 'x'.repeat(300) });
    const a = encryptForDevice(Buffer.from(text), device.keys);
    const b = encryptForDevice(Buffer.from(text), device.keys);
    expect(decryptOnDevice(a, device)).toBe(text);
    expect(a.equals(b)).toBe(false);
    expect(() => encryptForDevice(Buffer.alloc(4000), device.keys)).toThrow(/too long/);
  });

  it('signs a VAPID token the push service can check with the public key', () => {
    const keys = generateVapidKeys();
    const now = Date.UTC(2026, 11, 25, 12);
    const token = vapidToken(keys, 'https://fcm.googleapis.com', 'https://example.org', now);
    const [header, claims, signature] = token.split('.') as [string, string, string];
    expect(JSON.parse(fromB64url(header).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(fromB64url(claims).toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: now / 1000 + 12 * 3600,
      sub: 'https://example.org',
    });
    const point = fromB64url(keys.publicKey);
    expect(point).toHaveLength(65);
    const publicKey = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: b64url(point.subarray(1, 33)),
        y: b64url(point.subarray(33)),
      },
      format: 'jwk',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        fromB64url(signature),
      ),
    ).toBe(true);
  });

  it('only accepts the push services of browsers, over https', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://web.push.apple.com/QGx',
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
    ]) {
      expect(isPushService(ok), ok).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evilpush.apple.com/x',
      'https://localhost/x',
      'https://127.0.0.1/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'not a url',
    ]) {
      expect(isPushService(bad), bad).toBe(false);
    }
  });

  it('checks the keys of a device', () => {
    const { keys } = fakeDevice();
    expect(validDeviceKeys(keys.p256dh, keys.auth)).toBe(true);
    expect(validDeviceKeys(keys.p256dh, b64url(Buffer.alloc(8)))).toBe(false);
    expect(validDeviceKeys(b64url(Buffer.alloc(65, 4)), keys.auth)).toBe(false);
  });
});
