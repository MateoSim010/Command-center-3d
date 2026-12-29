// Service worker of the AI Command Center (Phase 5 · M28). It makes the app installable, shows
// notifications for an installed app, and shows a short offline page when the server cannot be
// reached. Since M62 it also shows Web Push messages while the app is closed: the server
// encrypts each one for this device, and the browser decrypts it before this code sees it.
// It caches nothing else: every page and API call goes to the server, so data is never stale and
// nothing private is stored on the device.
const OFFLINE = '/offline.html';

// The words around a push message, in the device's language (the same texts as the app's inbox;
// a test checks they match).
const TEXT = {
  en: {
    app: 'AI Command Center',
    test: 'Notifications work on this device.',
    action: { approve: 'Approve', decline: 'Decline', retry: 'Try again' },
    done: {
      approve: 'Approved: {title}',
      decline: 'Declined: {title}',
      retry: 'Started again: {title}',
    },
    signIn: 'Sign in to the Command Center to do this.',
    notAvailable: 'This was already dealt with.',
    failed: 'That did not work. Open the Command Center to try again.',
    bundle: { title: '{count} new notifications', more: 'And {count} more' },
    approvePlan: 'Open the plan to check, change or approve it.',
    approveChanges: 'Its changes wait for you to merge or discard them.',
    kind: {
      approval_needed: 'Waiting for you: {title}',
      task_failed: 'Failed: {title}',
      task_completed: 'Done: {title}',
      schedule_failed: 'Schedule could not start: {title}',
      decision_proposed: 'Decision proposed: {title}',
      memory_proposed: 'Something to remember? {title}',
      daily_briefing: 'Your daily briefing',
    },
    daily: {
      completed: '{count} done',
      failed: '{count} failed',
      waiting: '{count} waiting for you',
      running: '{count} running',
      queued: '{count} queued',
      none: 'Nothing happened since yesterday.',
    },
  },
  nl: {
    app: 'AI Command Center',
    test: 'Meldingen werken op dit apparaat.',
    action: { approve: 'Goedkeuren', decline: 'Afwijzen', retry: 'Opnieuw proberen' },
    done: {
      approve: 'Goedgekeurd: {title}',
      decline: 'Afgewezen: {title}',
      retry: 'Opnieuw gestart: {title}',
    },
    signIn: 'Log in bij het Command Center om dit te doen.',
    notAvailable: 'Dit is al afgehandeld.',
    failed: 'Dat lukte niet. Open het Command Center om het opnieuw te proberen.',
    bundle: { title: '{count} nieuwe meldingen', more: 'En nog {count}' },
    approvePlan: 'Open het plan om het te bekijken, aan te passen of goed te keuren.',
    approveChanges: 'De wijzigingen wachten tot jij ze samenvoegt of weggooit.',
    kind: {
      approval_needed: 'Wacht op jou: {title}',
      task_failed: 'Mislukt: {title}',
      task_completed: 'Klaar: {title}',
      schedule_failed: 'Planning kon niet starten: {title}',
      decision_proposed: 'Besluit voorgesteld: {title}',
      memory_proposed: 'Iets om te onthouden? {title}',
      daily_briefing: 'Je dagelijkse briefing',
    },
    daily: {
      completed: '{count} klaar',
      failed: '{count} mislukt',
      waiting: 'wacht op jou: {count}',
      running: '{count} bezig',
      queued: '{count} in de wachtrij',
      none: 'Sinds gisteren is er niets gebeurd.',
    },
  },
  de: {
    app: 'AI Command Center',
    test: 'Benachrichtigungen funktionieren auf diesem Gerät.',
    action: { approve: 'Freigeben', decline: 'Ablehnen', retry: 'Erneut versuchen' },
    done: {
      approve: 'Freigegeben: {title}',
      decline: 'Abgelehnt: {title}',
      retry: 'Neu gestartet: {title}',
    },
    signIn: 'Melde dich beim Command Center an, um das zu tun.',
    notAvailable: 'Das wurde schon erledigt.',
    failed: 'Das hat nicht geklappt. Öffne das Command Center, um es erneut zu versuchen.',
    bundle: { title: '{count} neue Benachrichtigungen', more: 'Und {count} weitere' },
    approvePlan: 'Öffne den Plan, um ihn zu prüfen, zu ändern oder freizugeben.',
    approveChanges: 'Die Änderungen warten darauf, dass du sie übernimmst oder verwirfst.',
    kind: {
      approval_needed: 'Wartet auf dich: {title}',
      task_failed: 'Fehlgeschlagen: {title}',
      task_completed: 'Fertig: {title}',
      schedule_failed: 'Zeitplan konnte nicht starten: {title}',
      decision_proposed: 'Entscheidung vorgeschlagen: {title}',
      memory_proposed: 'Etwas zum Merken? {title}',
      daily_briefing: 'Dein Tagesbriefing',
    },
    daily: {
      completed: '{count} fertig',
      failed: '{count} fehlgeschlagen',
      waiting: '{count} warten auf dich',
      running: '{count} laufen',
      queued: '{count} in der Warteschlange',
      none: 'Seit gestern ist nichts passiert.',
    },
  },
};

/** A link inside the app only: a push message cannot send the browser elsewhere. */
function appPath(link) {
  return typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') ? link : '/';
}

const ACTIONS = ['approve', 'decline', 'retry'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The buttons a message asks for, as the browser wants them (known actions only). */
function pushActions(data) {
  const t = TEXT[data.lang] || TEXT.en;
  const asked = Array.isArray(data.actions) ? data.actions : [];
  return ACTIONS.filter((a) => asked.includes(a)).map((a) => ({ action: a, title: t.action[a] }));
}

/**
 * A button was pressed (M63): the server checks again that it still fits and does it. Only the
 * notification's id and the action are sent; the browser's own sign-in proves who asks.
 */
async function act(data, action) {
  const t = TEXT[data.lang] || TEXT.en;
  let message = t.failed;
  let ok = false;
  if (ACTIONS.includes(action) && UUID.test(data.id || '')) {
    try {
      const res = await fetch(`/api/v1/notifications/${data.id}/act`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-acc-request': '1' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        ok = true;
        message = t.done[action].replace('{title}', () => data.title || '');
      } else if (res.status === 401) {
        message = t.signIn;
      } else if (res.status === 409) {
        message = t.notAvailable;
      }
    } catch {
      message = t.failed;
    }
  }
  await self.registration.showNotification(ok ? message : t.app, {
    body: ok ? '' : message,
    icon: '/icon-192.png',
    tag: `acc-${data.id || 'push'}`,
    data: { url: appPath(data.url || data.link || '/notifications') },
  });
}

const DAILY = ['completed', 'failed', 'waiting', 'running', 'queued'];

/** The counts of a daily briefing in words (M64), as the app says them. */
function dailyText(body, t) {
  let counts = {};
  try {
    counts = JSON.parse(body || '{}');
  } catch {
    counts = {};
  }
  const parts = DAILY.filter((k) => Number(counts[k]) > 0).map((k) =>
    t.daily[k].replace('{count}', String(Number(counts[k]))),
  );
  return parts.length ? parts.join(' · ') : t.daily.none;
}

/** Several notifications in one message (M65): how many, and the first few by name. */
function bundleText(bundle, t) {
  const items = Array.isArray(bundle?.items) ? bundle.items : [];
  const count = Math.max(Number(bundle?.count) || 0, items.length);
  const lines = items.map((i) =>
    (t.kind[i.kind] || '{title}').replace('{title}', () => i.title || ''),
  );
  const more = count - items.length;
  if (more > 0) lines.push(t.bundle.more.replace('{count}', String(more)));
  return [t.bundle.title.replace('{count}', String(count)), lines.join('\n')];
}

/** What a push message shows: [title, body]. */
function pushText(data) {
  const t = TEXT[data.lang] || TEXT.en;
  if (data.kind === 'test') return [t.app, t.test];
  if (data.kind === 'bundle') return bundleText(data.bundle, t);
  const heading = t.kind[data.kind];
  const title = heading ? heading.replace('{title}', () => data.title || '') : t.app;
  if (data.kind === 'daily_briefing') return [title, dailyText(data.body, t)];
  const body =
    data.kind === 'approval_needed'
      ? data.body === 'plan'
        ? t.approvePlan
        : t.approveChanges
      : data.body || '';
  return [title, body];
}
const CACHE = 'acc-offline-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(OFFLINE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const [title, body] = pushText(data);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      // The same tag as the app's own alert for this item, so it never shows twice.
      tag: data.id ? `acc-${data.id}` : 'acc-push',
      actions: pushActions(data),
      data: {
        url: appPath(data.link || '/notifications'),
        id: data.id,
        title: data.title,
        lang: data.lang,
      },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action) {
    event.waitUntil(act(event.notification.data || {}, event.action));
    return;
  }
  const url = appPath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if ('focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
