# TDR 0071 — Quiet hours and bundling

Status: Accepted (2026-12-27)

## Context

Since M62 alerts reach the owner's devices while the app is closed. Agents work at night too, and
a plan with many tasks can finish or fail all at once. Phase 11 asks for no alerts at night unless
they are urgent, and for many alerts at once to become one.

## Decision

**Every alert waits first, in the database.**

- A new alert is stored with `notifications.alert_waiting = true`. Sending takes it (sets it to
  false) in one statement, so it goes out once, also with two looks at the same time.
- What waits survives a restart: a look every 10 seconds sends what is due.
- Something the owner has read or dealt with in the meantime no longer waits and is not sent.

**Quiet hours.**

- `user_settings` stores a start, an end and the time zone of the owner's browser, so the hours
  follow summer and winter time. They may run past midnight. The end itself is no longer quiet.
- Off by default. The app suggests 22:00 to 07:00.
- During quiet hours only a notification with priority `urgent` goes to devices. The rest is in
  the inbox at once, and goes to devices together when the quiet hours end.
- `GET/PATCH /api/v1/notifications/quiet {from, until, timeZone}`. The same start and end is
  refused.

**Bundling.**

- The first alert goes out at once. Alerts in the minute after it wait and then go out together.
  A single alert is therefore never delayed, and a burst gives two messages at most in its first
  minute.
- The moment of the last alert is claimed in the database (`alerts_sent_at`), so of many at once
  exactly one is first.
- One waiting alert is sent as itself, with its buttons (M63). Several become a message of the
  kind `bundle`: how many there are and the first three by name, most important first. It has no
  buttons and opens the inbox.
- Urgent alerts are never bundled.

**The daily briefing (M64).**

- A time the owner chose inside their own quiet hours still counts: it comes then, spoken too.
- If the computer was off at the chosen time and starts during quiet hours, the briefing waits
  until they end, or is skipped when the day has passed.

**The open app.** A notification tells whether it is `held`. The app's own alerts (without Web
Push) leave held ones alone and also show several at once as one.

## Consequences

- Nothing changes for an owner without quiet hours, except that bursts arrive as one message.
- If the computer is off when the quiet hours end, waiting alerts go out when it starts.
- If the server stops between taking an alert and sending it, devices miss it; it is still unread
  in the inbox.
