# TDR 0035 — Mobile companion

Status: Accepted (2026-12-23)

## Context

Spec §22 (Mobile) asks for a companion on the phone: chat, voice, start tasks, monitor agents,
approve actions, notifications, results and basic project management, without copying the whole
desktop environment. The web app already has all of these, but its layout was made for a laptop:
the sidebar took most of a phone screen and some pages were wider than the screen. A local install
listens only on `127.0.0.1`, so a phone cannot reach it at all.

## Decision

**One web app, with a phone layout.** Below 768 px the shell renders a top bar with a menu (every
section) and a tab bar with the four places a phone needs most: home, chats, activity and
projects. Only one layout is rendered at a time, never a hidden second one. Every page is checked
at 390 px for content wider than the screen; responsive grids get an explicit single column on a
phone, and form fields never exceed their container. Safe areas (notch, home bar) are respected.

**What needs the owner is visible everywhere.** Pending approvals plus plans that wait for
approval are counted and shown as a badge on Activity (sidebar, menu and tab bar).

**Installable (PWA).** A web manifest, icons and a small service worker make the app installable
on Android and iPhone. The service worker caches only an offline page; pages and API answers always
come from the server, so nothing private is stored on the device and nothing goes stale.

**Notifications without a push service.** On a device where the owner turns them on (Settings →
Notifications and app, after the browser's own permission prompt), the app shows a notification when the
number of things waiting for the owner goes up while the app is in the background. The count comes
from the live updates the app already receives (M20). There is no Web Push: that would send data
through Google's or Apple's push servers and needs the server to be reachable from them.

**Reaching the phone through Tailscale Serve.** The server keeps binding to `127.0.0.1`. The README
explains `tailscale serve --bg 3000`, which gives the owner's devices an HTTPS address on their
private network. Requests then come from the same origin as the page, so the CSRF header check and
cookies work unchanged, and HTTPS makes the service worker and notifications available.

## Alternatives considered

- **A native app (React Native, Capacitor):** a second code base or a store release for features
  the web app already has. Not worth it for one owner.
- **Binding the server to the local network:** plain HTTP on the network, no service worker or
  notifications, and the Command Center open to everyone on that network.
- **Web Push:** notifications with the app closed, but through third-party push services and with
  the server reachable from the internet. Possible later if the owner wants it.

## Consequences

- Notifications arrive while the app is open or installed and running in the background; with
  the app fully closed there are none.
- Tailscale is an external service the owner installs; the Command Center does not depend on it.
- The desktop layout is unchanged.
