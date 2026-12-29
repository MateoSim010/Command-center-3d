import type { PushLanguage } from '@acc/contracts';
import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * Notifications on this device (Phase 5 · M28): when something new waits for the owner while the
 * app is in the background, the browser shows a notification. Opt-in per device; nothing is sent
 * through a push service, so it works while the app is open or installed and running.
 */

const KEY = 'acc.notify';
const subscribers = new Set<() => void>();

export const notificationsSupported = () =>
  typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext;

function enabled(): boolean {
  return (
    notificationsSupported() &&
    localStorage.getItem(KEY) === '1' &&
    Notification.permission === 'granted'
  );
}

export function useNotificationsEnabled(): boolean {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    enabled,
    () => false,
  );
}

/** Asks for permission (only after the owner pressed the button) and remembers the choice. */
export async function setNotifications(on: boolean): Promise<boolean> {
  if (!notificationsSupported()) return false;
  if (on && Notification.permission !== 'granted') {
    const result = await Notification.requestPermission();
    if (result !== 'granted') {
      for (const fn of subscribers) fn();
      return false;
    }
  }
  localStorage.setItem(KEY, on ? '1' : '0');
  for (const fn of subscribers) fn();
  return on;
}

/** Buttons on a notification (M63): only the service worker can show and handle them. */
export interface AlertActions {
  actions: { action: string; title: string }[];
  data: { id: string; title: string; lang: string };
}

async function show(
  title: string,
  body: string,
  url = '/activity',
  tag = 'acc-needs-you',
  extra?: AlertActions,
) {
  const options: NotificationOptions & { actions?: { action: string; title: string }[] } = {
    body,
    icon: '/icon-192.png',
    tag,
    data: { url, ...extra?.data },
  };
  // An installed app shows notifications through its service worker (required on Android).
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (registration) {
    if (extra?.actions.length) options.actions = extra.actions;
    await registration.showNotification(title, options);
    return;
  }
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    window.location.assign(url);
  };
}

/**
 * What of the inbox is news for the device: unread, meant as an alert, not seen before, and not
 * held by quiet hours or bundling (M65).
 */
export function inboxNews(
  seen: ReadonlySet<string> | null,
  items: readonly { id: string; alert: boolean; held: boolean; read: boolean }[],
): string[] {
  if (seen === null) return [];
  return items.filter((n) => n.alert && !n.held && !n.read && !seen.has(n.id)).map((n) => n.id);
}

/**
 * Notifications on this device from the inbox (M58): a new unread notification whose kind is set
 * to "alert" is shown while the app is in the background. What was there on loading is not news.
 * Several at once become one (M65).
 */
export function useInboxAlerts(
  items:
    | readonly { id: string; alert: boolean; held: boolean; read: boolean; link: string | null }[]
    | undefined,
  text: (id: string) => [string, string],
  bundle: (ids: string[]) => [string, string],
  actions?: (id: string) => AlertActions | undefined,
) {
  const seen = useRef<Set<string> | null>(null);
  const on = useNotificationsEnabled();
  useEffect(() => {
    if (!items) return;
    const news = inboxNews(seen.current, items);
    seen.current = new Set([
      ...(seen.current ?? []),
      ...items.filter((n) => !n.held).map((n) => n.id),
    ]);
    // With Web Push on (M62) the service worker shows alerts, also while the app is closed.
    if (!on || !document.hidden || pushDeviceId()) return;
    if (news.length > 1) {
      void show(...bundle(news), '/notifications', `acc-${news[0]}`).catch(() => undefined);
    } else if (news[0]) {
      const id = news[0];
      const item = items.find((n) => n.id === id);
      const [title, body] = text(id);
      void show(title, body, item?.link ?? '/notifications', `acc-${id}`, actions?.(id)).catch(
        () => undefined,
      );
    }
  }, [items, on, text, bundle, actions]);
}

/*
 * Web Push (Phase 11 · M62, TDR 0068): alerts while the app is closed. The browser subscribes
 * at its push service with the server's public key; the server encrypts every message for this
 * device. The device remembers which subscription is its own, to turn it off again.
 */

const PUSH_KEY = 'acc.push';

export const pushSupported = () =>
  notificationsSupported() && 'serviceWorker' in navigator && 'PushManager' in window;

/** The subscription id of this device at the server, when push is on here. */
export const pushDeviceId = () =>
  typeof localStorage === 'undefined' ? null : localStorage.getItem(PUSH_KEY);

/** base64url → bytes, for `applicationServerKey`. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const b64 = key.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** A short name for this device, such as "Edge on Windows". */
export function deviceLabel(ua: string): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /iPhone|iPad/.test(ua)
    ? 'iPhone'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'Mac'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (!reg) return undefined;
  return navigator.serviceWorker.ready;
}

export type PushResult = 'on' | 'denied' | 'unavailable';

/** Subscribes this device (only after the owner pressed the button). */
export async function enablePush(deps: {
  publicKey: () => Promise<string>;
  save: (sub: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label: string;
    lang: PushLanguage;
  }) => Promise<{ id: string }>;
  lang: PushLanguage;
}): Promise<PushResult> {
  if (!pushSupported()) return 'unavailable';
  if (Notification.permission !== 'granted') {
    if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  }
  const reg = await registration();
  if (!reg) return 'unavailable';
  const key = keyBytes(await deps.publicKey());
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (an older server key) cannot be reused.
  if (sub && sub.options.applicationServerKey) {
    const old = new Uint8Array(sub.options.applicationServerKey);
    if (old.length !== key.length || old.some((b, i) => b !== key[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const json = sub.toJSON();
  const saved = await deps.save({
    endpoint: sub.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
    label: deviceLabel(navigator.userAgent),
    lang: deps.lang,
  });
  localStorage.setItem(PUSH_KEY, saved.id);
  localStorage.setItem(KEY, '1');
  for (const fn of subscribers) fn();
  return 'on';
}

/** Turns push off on this device: unsubscribes at the push service and at the server. */
export async function disablePush(remove: (id: string) => Promise<unknown>): Promise<void> {
  const id = pushDeviceId();
  const reg = pushSupported() ? await registration() : undefined;
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe().catch(() => false);
  localStorage.removeItem(PUSH_KEY);
  for (const fn of subscribers) fn();
  if (id) await remove(id).catch(() => undefined);
}

export function usePushEnabled(): string | null {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    pushDeviceId,
    () => null,
  );
}
