import { z } from 'zod';

/**
 * Web Push (Phase 11 · M62, TDR 0068): notifications on a device while the app is closed. The
 * browser gives an address at its push service (Google, Apple, Mozilla or Microsoft) and two
 * keys; the server encrypts every notification for that device, so the push service only passes
 * on what it cannot read.
 */

/** The languages a device can ask its notifications in (the app's own languages). */
export const PUSH_LANGUAGES = ['en', 'nl', 'de'] as const;
export type PushLanguage = (typeof PUSH_LANGUAGES)[number];

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/, 'must be base64url');

export const pushKeyResponseSchema = z.object({
  /** The server's public VAPID key (base64url, uncompressed P-256 point). */
  publicKey: z.string(),
});

export const createPushSubscriptionRequestSchema = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({
    /** The device's public key (65 bytes). */
    p256dh: base64url.max(200),
    /** Its authentication secret (16 bytes). */
    auth: base64url.max(100),
  }),
  /** A name for the device, such as "Chrome on Windows". */
  label: z.string().trim().max(80).optional(),
  lang: z.enum(PUSH_LANGUAGES).default('en'),
});
export type CreatePushSubscriptionRequest = z.input<typeof createPushSubscriptionRequestSchema>;

export const pushSubscriptionSchema = z.object({
  id: z.uuid(),
  label: z.string(),
  /** Which push service delivers it (its host name only). */
  service: z.string(),
  lang: z.enum(PUSH_LANGUAGES),
  createdAt: z.iso.datetime(),
  lastSentAt: z.iso.datetime().nullable(),
  /** Sending failed the last time(s); after five failures in a row it is removed. */
  failures: z.number().int(),
});
export type PushSubscription = z.infer<typeof pushSubscriptionSchema>;

export const listPushSubscriptionsResponseSchema = z.object({
  subscriptions: z.array(pushSubscriptionSchema),
});
export const pushSubscriptionResponseSchema = z.object({ subscription: pushSubscriptionSchema });

export const testPushRequestSchema = z.object({ id: z.uuid().optional() });
export const testPushResponseSchema = z.object({
  sent: z.number().int(),
  failed: z.number().int(),
});

/**
 * What a device gets, encrypted: the facts of the notification. The service worker adds the
 * words around them ("Failed:") in the device's language, as the app does.
 */
export interface PushPayload {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  lang: PushLanguage;
  /** Buttons on the notification (M63); devices without buttons (iPhone) leave them out. */
  actions: string[];
  /** Several notifications in one message (M65, kind "bundle"): the first few, and how many. */
  bundle?: { count: number; items: { kind: string; title: string }[] };
}
