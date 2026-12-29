# TDR 0069 — Acting from a notification

Status: Accepted (2026-12-25)

## Context

Since M62 (TDR 0068) an alert reaches the owner's devices while the app is closed. To do
something about it, the owner still had to open the app, find the task and press the button
there. Phase 11 asks that they can act from where they are.

## Decision

**Three actions, for the cases where one press is enough.**

| Notification              | Buttons          | What happens                                     |
| ------------------------- | ---------------- | ------------------------------------------------ |
| A plan waits for approval | Approve, Decline | the plan starts, or the task is cancelled        |
| A task failed             | Try again        | a new task with the same request (as in the app) |

Changes waiting to be merged get no button. The owner should see the diff first, so the
notification only opens the task.

**The server checks; the device only asks.**

- `POST /api/v1/notifications/:id/act {action}`. The device sends only the notification's id and
  the action. It sends no task id and no address.
- The server:
  1. looks up the notification of this owner;
  2. checks that the action belongs to its kind;
  3. looks up the task it is about;
  4. checks again that the action still fits (the plan still waits; the task still failed);
  5. then does what the app's own button does (`plans.approve`, `tasks.cancel`, `tasks.retry`).
- Afterwards the notification is read and the audit log notes `notification.act`.
- If it was already dealt with (pressed on two devices, or in the app), the server answers 409
  `action_not_available` and nothing happens.
- The usual sign-in and CSRF checks apply. The service worker sends the browser's session
  cookie and the app's request header, so a signed-out device gets 401 and is asked to sign in.

**Where the buttons are.**

- `notification.actions` lists them; they are empty once the notification is read. One function
  in the contracts decides this for the server, the push message and the app.
- Push messages carry the same list. The service worker shows only buttons it knows, in the
  device's language.
- After a press, it replaces the notification with what happened: "Approved: …", "This was
  already dealt with", or "Sign in to the Command Center to do this".
- The app's own alerts (while it runs in the background) get the same buttons.
- The inbox page shows them too.

## Consequences

- Approving a plan from the lock screen is one press. It is still the owner's own press, signed
  in, and checked again on the server. Plans whose steps change things keep waiting for that
  press, as Phase 10 decided.
- iPhones and iPads do not show buttons on web notifications. There, a tap opens the task, and
  the owner acts in the app (or on the inbox page).
- A notification that sat unseen for days still works, as long as the task still waits.

## Also fixed (found by the Phase 10 acceptance test)

- **A queued task could start twice.** Two paths can start it: when the task is made, and the
  queue, which can work from an older list. The task then got two runs and could report its end
  twice. Now a task is started by one starter at a time and read again just before it starts.
- **A run freed its slot before its end was written.** For a moment, the database could show one
  more running run than the limit of three. The slot now stays taken until the run's final status
  is stored.
