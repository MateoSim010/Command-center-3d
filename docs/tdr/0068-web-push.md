# TDR 0068 — Web Push: alerts while the app is closed

Status: Accepted (2026-12-25)

## Context

TDR 0064 left one question to the owner: notifications on a device while the Command Center is
fully closed. That needs Web Push, and so a push service run by the browser's maker. On
2026-12-25 the owner chose to turn it on.

## Decision

**Standards, written out with Node's own crypto.** No extra package:

- RFC 8291: each message is encrypted for one device (ECDH P-256, HKDF-SHA-256, AES-128-GCM), with
  a fresh key pair and salt per message. The push service passes on bytes it cannot read.
- RFC 8188: the `aes128gcm` content coding, one record.
- RFC 8292: VAPID. A token signed with the server's key, valid for 12 hours, for that one push
  service. The contact (`sub`) is the project's public page, never the owner's address.
- A test checks the encryption against the example in RFC 8291 (appendix A), byte for byte.

**The server's key.**

- One P-256 key pair per owner, made the first time it is needed.
- Stored encrypted with the owner's other secrets (purpose `push.vapid`, TDR 0006).
- It stays the same: browsers subscribed with it would otherwise stop getting messages.

**Devices.**

- `push_subscriptions` stores, for each device:
  - its address at the push service (`endpoint`, unique);
  - its public keys (`p256dh`, `auth`);
  - a name ("Edge on Windows");
  - its language (en or nl);
  - when a message was last sent, and how many failed in a row.
- Only the push services of browsers are accepted, over https on port 443, without credentials
  in the address:
  - Google (`fcm.googleapis.com`);
  - Apple (`*.push.apple.com`);
  - Mozilla (`*.push.services.mozilla.com`);
  - Microsoft (`*.notify.windows.com`).
    Any other address is refused, so the server never posts to an address someone made up.
- The device keys must be a P-256 point and a 16-byte secret.
- The same browser subscribing again replaces its entry.

**What is sent.**

- Only a new notification whose kind is set to "Inbox and devices" (`alert`), once per event
  (the dedupe key still applies).
- The message holds the facts: id, kind, title, body (at most 300 characters), link, language.
- The service worker adds the words around them ("Failed:") in the device's language. It uses
  the same texts as the inbox; a test checks they match.
- It opens only links inside the app.
- Urgency follows the priority (high for high and urgent). A message waits at most a day at the
  push service.
- The app's own alert and the push message use the same tag, so the same item never shows twice.
  With push on, the open app leaves alerts to the service worker.

**When sending fails.**

- 404 or 410: the browser unsubscribed or the address expired, so the device is removed.
- Any other refusal is counted; after five in a row the device is removed.
- No answer at all is not counted: this computer may be offline. The alert then waits and is tried
  again (since M66, TDR 0072).
- Logs name only the push service, never the device's address.
- Sending never throws: a notification must not break the work.

**API.**

- `GET /api/v1/push/key`
- `GET /api/v1/push/subscriptions`
- `POST /api/v1/push/subscriptions`
- `DELETE /api/v1/push/subscriptions/:id`
- `POST /api/v1/push/test {id?}`

**Web.** A card in Settings, **Notifications when the app is closed**:

- turn it on or off for this device (after the owner presses the button, the browser asks);
- every device that gets them, with its push service and when it last got one;
- a test message, and remove.

## Consequences

- Alerts reach the PC (Chrome, Edge, Firefox) while the Command Center tab is closed, as long as
  the browser runs.
- On a phone, alerts arrive while the app is closed. The phone reaches the Command Center through
  Tailscale (HTTPS); on an iPhone, the app must be on the Home Screen (iOS 16.4 or later).
- The push service sees which device gets a message, when, its size and urgency, but not what it
  says.
- The owner's own computer must be on and the Command Center running to send anything (Phase 10:
  it runs only on the owner's PC for now).
- A browser that renews its subscription by itself (`pushsubscriptionchange`) is not followed
  yet: the device then stops getting messages, is removed after 404/410, and the owner turns it on
  again.
