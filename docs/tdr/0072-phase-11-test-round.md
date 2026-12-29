# TDR 0072 — Phase 11 test round

Status: Accepted (2026-12-27)

## Context

M62 to M65 each came with their own tests. The last milestone of Phase 11 checks alerts the way
they are used: a computer that sleeps, two devices with the same buttons, a night with quiet
hours, and a real browser.

## Decision

**One acceptance suite**, `phase11.acceptance.integration.test.ts`:

- **No connection.** Seven alerts while nothing answers: no device is lost or blamed, and the
  alerts arrive as one when the connection is back. An urgent one also comes in quiet hours.
- **A restart at night.** What waits survives it and reaches every device once, also when several
  looks happen at the same moment.
- **The longest texts** (three-byte characters, quotes, control characters, emoji) fit in the
  4096 bytes a push service accepts.
- **"Try again" pressed on two devices at once, or twice**, starts one new task.
- **Security.** Another user's devices, alerts, buttons and quiet hours stay apart. A device's
  address and keys are never sent back or logged in the audit log. Every route needs a session,
  and every change needs the app's header.

**One browser test**, `runs.with-push.spec.ts`: Chromium gives a push message to the real service
worker. It shows the notification with its buttons, declines a real plan with the browser's own
sign-in, and says so when it was already dealt with or the owner is signed out. The message comes
in through the browser's developer tools, and the button's code is called directly.

## Found and fixed

- **"Try again" could start the work more than once.** A failed task stays failed, so a second
  press started a second task, with its own cost. Now marking the notification read claims it.
  A read notification no longer starts a task; the task's own page still can.
- **A computer without internet lost its devices.** Every alert counted as a failure of the
  device, and after five the phone was removed without a word. Now only a refusal by the push
  service counts. Alerts that met no connection wait and are tried again.
- **Control characters** in a title could make a message too long to send. They become spaces.

## What only the owner can check

These need real devices and the browsers' push services:

- an alert on a phone while the app is closed and the screen is locked (Android and iPhone);
- the buttons on an Android and a Windows notification; on an iPhone, a tap opens the task;
- that the PC wakes up in the morning and what waited at night arrives as one.

## Consequences

- Phase 11 is done.
- Signing out does not turn off push on that device. The owner turns it off under Settings, or
  removes the device there.
