# TDR 0064 — Notifications: a stored inbox

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for notifications:

- stored, with a priority and read/unread;
- settings per kind;
- approval requests;
- optionally, push to the phone.

What existed: a badge with "what needs you" (pending approvals and draft plans, M28), and a
notification on the device when that count went up while the app was in the background. Nothing
was stored. A failed task, a finished one or an agent's proposal left no trace the owner could go
back to.

## Decision

**One inbox.**

- `notifications` stores, for each item:
  - kind and priority;
  - the title and body of what it is about (a task's title, an error, a result's start);
  - a link in the app;
  - its source (type and id);
  - a dedupe key, unique per owner;
  - whether it was meant as an alert;
  - when it was read.
- The text around them ("Failed:", "Waiting for you:") is added by the app in the owner's
  language. The server stores no sentences of its own.

**Kinds and who makes them.**

| Kind                | Made when                                                              | Priority                       | Default           |
| ------------------- | ---------------------------------------------------------------------- | ------------------------------ | ----------------- |
| `approval_needed`   | a task becomes "waiting for you" (a plan to approve, changes to merge) | high (urgent for urgent tasks) | inbox and devices |
| `task_failed`       | a task fails (also over its time or budget, M56)                       | high (urgent)                  | inbox and devices |
| `task_completed`    | a task is done                                                         | normal (low for low tasks)     | inbox             |
| `schedule_failed`   | a schedule could not make its task                                     | high                           | inbox and devices |
| `decision_proposed` | an agent proposes a decision                                           | normal                         | inbox             |
| `memory_proposed`   | an agent proposes a memory                                             | low                            | inbox             |

The tasks service makes them from its status changes, which every plan and run goes through.
The decision and memory tools make them for proposals.

When something is dealt with elsewhere, its notification is marked read:

- a task that leaves "waiting for you";
- a memory proposal that is kept or discarded.

**Settings per kind.**

- Each kind is one of: off (nothing stored), inbox only, or inbox and devices (`alert`).
- They are stored in `user_settings.notify` as JSON; missing kinds use the defaults.
- `GET/PATCH /api/v1/notifications/settings`.

**On devices.**

- The app shows a browser notification on the device when:
  - a new unread item arrives that was meant as an alert;
  - the device allowed notifications (Settings, this device);
  - the app is in the background.
- This replaces the old count-based notification.
- At most three are shown at once, each linking to its item.
- This works while the app is open or installed and running.
- Nothing goes through a push service.

**API.**

- `GET /api/v1/notifications?unread&limit` (with the unread count)
- `PATCH /api/v1/notifications/:id {read}`
- `DELETE /api/v1/notifications/:id`
- `POST /api/v1/notifications/read-all`

**Web.**

- A **Notifications** page (inbox, only unread, mark read or unread, mark all, delete).
- An unread badge in the menu.
- A card in Settings with the level for each kind.

## Not decided here: push while the app is closed

A notification on a phone while the app is fully closed needs Web Push. That means:

- a push service run by Google (Chrome, Android) or Apple (Safari, iPhone);
- VAPID keys;
- on the iPhone, the app installed on the home screen.

The content can be encrypted end to end. Still, every notification then passes through that
company's service. That is the owner's choice to make, so it is left out until they decide.
The inbox, settings and alerts do not change when it is added: it would be one more way to
deliver an alert.

## Consequences

- Every task and proposal leaves a trace the owner can return to; nothing is sent anywhere.
- Old notifications are kept until the owner deletes them. A clean-up of old read ones can follow
  when the list gets long.
- Approvals that are not part of a task (a workflow waiting for approval) still show in the
  "needs you" badge, not in the inbox.
