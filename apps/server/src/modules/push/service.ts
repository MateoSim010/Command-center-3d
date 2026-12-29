import {
  createPushSubscriptionRequestSchema,
  type NotificationKind,
  notificationActions,
  type PushPayload,
  type PushSubscription,
  type TaskPriority,
  testPushRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, sql } from 'drizzle-orm';
import type { JsonWebKey } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { SecretsService } from '../secrets/service.js';
import {
  encryptForDevice,
  generateVapidKeys,
  isPushService,
  vapidAuthorization,
  validDeviceKeys,
  type VapidKeys,
  vapidKeysFrom,
} from './webpush.js';

const { pushSubscriptions, secrets: secretsTable } = schema;

const VAPID_PURPOSE = 'push.vapid';
/** Who sends, for the push services (RFC 8292 asks for a contact). The project's public page. */
export const PUSH_CONTACT = 'https://github.com/MateoSim010/NewProjectAiCommandCenter';
/** After this many refusals in a row by its push service, a device is removed. */
const MAX_FAILURES = 5;
/** A push message waits at most a day at the push service for a device that is off. */
const TTL_SECONDS = 24 * 3600;
const MAX_BODY = 300;

/** Control characters take six bytes each in JSON; without them the longest message still fits. */
const plain = (text: string) => text.replace(/[^\P{Cc}\n]/gu, ' ');

const URGENCY: Record<TaskPriority, string> = {
  low: 'low',
  normal: 'normal',
  high: 'high',
  urgent: 'high',
};

export interface PushNotice {
  id: string;
  kind: string;
  priority: TaskPriority;
  title: string;
  body: string;
  link: string | null;
  /** Several notifications in one message (M65); the kind is then "bundle". */
  bundle?: PushPayload['bundle'];
}

export interface PushOptions {
  /** How messages reach the push services (tests: a stand-in). */
  fetch?: typeof fetch;
  /** Which endpoints are accepted (tests: their stand-in). Default: the browsers' services. */
  allowEndpoint?: (endpoint: string) => boolean;
}

export type PushService = ReturnType<typeof createPushService>;

const notFound = () => new AppError(404, 'not_found', 'Device not found');

/**
 * Web Push (Phase 11 · M62, TDR 0068): the devices that get the owner's alerts while the app is
 * closed, and sending to them. Each message is encrypted for its device; the push service only
 * sees an address, a size and an urgency. Sending never throws: a dead device is removed, a
 * refused message is counted. No answer at all says nothing about the device (this computer may be
 * offline), so that is not counted.
 */
export function createPushService(deps: {
  db: Database;
  secrets: SecretsService;
  audit: AuditService;
  log: FastifyBaseLogger;
  options?: PushOptions;
}) {
  const { db, secrets, audit, log } = deps;
  const send = deps.options?.fetch ?? fetch;
  const allowed = deps.options?.allowEndpoint ?? isPushService;
  const cache = new Map<string, Promise<VapidKeys>>();

  /** The owner's VAPID key pair, made once and kept encrypted with their other secrets. */
  function keysFor(ownerId: string): Promise<VapidKeys> {
    let keys = cache.get(ownerId);
    if (!keys) {
      keys = (async () => {
        const [row] = await db
          .select({ id: secretsTable.id })
          .from(secretsTable)
          .where(and(eq(secretsTable.ownerId, ownerId), eq(secretsTable.purpose, VAPID_PURPOSE)))
          .orderBy(secretsTable.createdAt)
          .limit(1);
        if (row) {
          return vapidKeysFrom(JSON.parse(await secrets.reveal(ownerId, row.id)) as JsonWebKey);
        }
        const fresh = generateVapidKeys();
        await secrets.store(ownerId, VAPID_PURPOSE, JSON.stringify(fresh.jwk));
        return fresh;
      })();
      keys.catch(() => cache.delete(ownerId));
      cache.set(ownerId, keys);
    }
    return keys;
  }

  const toSubscription = (r: typeof pushSubscriptions.$inferSelect): PushSubscription => ({
    id: r.id,
    label: r.label,
    service: new URL(r.endpoint).hostname,
    lang: r.lang,
    createdAt: r.createdAt.toISOString(),
    lastSentAt: r.lastSentAt?.toISOString() ?? null,
    failures: r.failures,
  });

  /** Sends one message to one device: taken, refused, or no connection to the push service. */
  async function deliver(
    ownerId: string,
    sub: typeof pushSubscriptions.$inferSelect,
    notice: PushNotice,
  ): Promise<'sent' | 'refused' | 'offline'> {
    const payload: PushPayload = {
      id: notice.id,
      kind: notice.kind,
      title: plain(notice.title),
      body: plain(notice.body.slice(0, MAX_BODY)),
      link: notice.link,
      lang: sub.lang,
      actions:
        notice.kind === 'test' || notice.kind === 'bundle'
          ? []
          : notificationActions({ kind: notice.kind as NotificationKind, body: notice.body }),
      ...(notice.bundle && {
        bundle: {
          count: notice.bundle.count,
          items: notice.bundle.items.map((i) => ({ kind: i.kind, title: plain(i.title) })),
        },
      }),
    };
    const url = new URL(sub.endpoint);
    const keys = await keysFor(ownerId);
    const body = new Uint8Array(encryptForDevice(Buffer.from(JSON.stringify(payload)), sub));
    let status = 0;
    try {
      const res = await send(sub.endpoint, {
        method: 'POST',
        headers: {
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(TTL_SECONDS),
          urgency: URGENCY[notice.priority],
          authorization: vapidAuthorization(keys, url.origin, PUSH_CONTACT),
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
    } catch (err) {
      // The endpoint is the device's private address: log only which service it was.
      log.warn({ err, service: url.hostname }, 'push message not sent');
    }
    if (status >= 200 && status < 300) {
      await db
        .update(pushSubscriptions)
        .set({ lastSentAt: new Date(), failures: 0 })
        .where(eq(pushSubscriptions.id, sub.id));
      return 'sent';
    }
    if (status === 0) return 'offline';
    if (status === 404 || status === 410 || sub.failures + 1 >= MAX_FAILURES) {
      // The browser unsubscribed or the address expired: it will never arrive.
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      log.info({ service: url.hostname, status }, 'push device removed');
    } else {
      await db
        .update(pushSubscriptions)
        .set({ failures: sql`${pushSubscriptions.failures} + 1` })
        .where(eq(pushSubscriptions.id, sub.id));
      log.warn({ service: url.hostname, status }, 'push service refused a message');
    }
    return 'refused';
  }

  async function devices(ownerId: string, id?: string) {
    return db
      .select()
      .from(pushSubscriptions)
      .where(
        and(eq(pushSubscriptions.ownerId, ownerId), ...(id ? [eq(pushSubscriptions.id, id)] : [])),
      );
  }

  async function sendAll(ownerId: string, notice: PushNotice, id?: string) {
    const results = await Promise.all(
      (await devices(ownerId, id)).map((sub) => deliver(ownerId, sub, notice)),
    );
    const sent = results.filter((r) => r === 'sent').length;
    return {
      sent,
      failed: results.length - sent,
      offline: results.length > 0 && results.every((r) => r === 'offline'),
    };
  }

  return {
    async publicKey(ownerId: string): Promise<string> {
      return (await keysFor(ownerId)).publicKey;
    },

    async list(ownerId: string): Promise<PushSubscription[]> {
      const rows = await devices(ownerId);
      return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(toSubscription);
    },

    async subscribe(ownerId: string, input: unknown): Promise<PushSubscription> {
      const req = createPushSubscriptionRequestSchema.parse(input);
      if (!allowed(req.endpoint)) {
        throw new AppError(400, 'push_service_unknown', 'This push service is not supported');
      }
      if (!validDeviceKeys(req.keys.p256dh, req.keys.auth)) {
        throw new AppError(400, 'push_keys_invalid', 'The device keys are not valid');
      }
      await keysFor(ownerId);
      const values = {
        ownerId,
        endpoint: req.endpoint,
        p256dh: req.keys.p256dh,
        auth: req.keys.auth,
        label: req.label ?? '',
        lang: req.lang,
        failures: 0,
      };
      // The same browser subscribing again (new keys, or another account) replaces its entry.
      const [row] = await db
        .insert(pushSubscriptions)
        .values(values)
        .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values })
        .returning();
      if (!row) throw new Error('insert returned no row');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'push.subscribe',
        targetType: 'push_subscription',
        targetId: row.id,
        metadata: { service: new URL(row.endpoint).hostname, label: row.label },
      });
      return toSubscription(row);
    },

    async unsubscribe(ownerId: string, id: string): Promise<void> {
      const rows = await db
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.ownerId, ownerId)))
        .returning({ id: pushSubscriptions.id });
      if (!rows.length) throw notFound();
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'push.unsubscribe',
        targetType: 'push_subscription',
        targetId: id,
      });
    },

    /** Sends a test message to every device, or one. */
    async test(ownerId: string, input: unknown) {
      const { id } = testPushRequestSchema.parse(input ?? {});
      if (id && !(await devices(ownerId, id)).length) throw notFound();
      const { sent, failed } = await sendAll(
        ownerId,
        {
          id: crypto.randomUUID(),
          kind: 'test',
          priority: 'normal',
          title: '',
          body: '',
          link: '/notifications',
        },
        id,
      );
      return { sent, failed };
    },

    /**
     * An alert from the inbox to every device; it never throws. False when no push service could
     * be reached, so the alert is worth another try later.
     */
    async alert(ownerId: string, notice: PushNotice): Promise<boolean> {
      try {
        return !(await sendAll(ownerId, notice)).offline;
      } catch (err) {
        log.warn({ err }, 'could not send push messages');
        return true;
      }
    },
  };
}
