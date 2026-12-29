# TDR 0070 — The daily briefing

Status: Accepted (2026-12-25)

## Context

Since M59 the owner can ask "what have you been working on?", and the app shows "while you were
away" when they come back. Phase 11 asks that the Command Center also comes to the owner by
itself: once a day, at a time they choose, a short summary on their devices, said out loud when
the voice window runs.

## Decision

**A time in the owner's own time zone.**

- `user_settings` stores:
  - `daily_briefing_time`: "HH:MM", or null for off;
  - `daily_briefing_time_zone`: an IANA name. The browser sends its own when the owner sets the
    time, so "07:30" means their own morning, with summer and winter time.
  - `daily_briefing_speak`;
  - `daily_briefing_last`: the local date it was last sent on.
- `GET/PATCH /api/v1/briefing/daily {time, timeZone, speak}`. A wrong time or an unknown time
  zone is refused.

**When it comes.**

- A look every minute: a briefing is due at or after the owner's time, on a local date it was not
  sent yet.
- It is claimed in the database first (`daily_briefing_last`), so two looks at once send it once.
- If the computer was off at that time, it comes when the Command Center starts later that day,
  never twice on one day and never for a day that has passed.
- A time set when it has already passed today waits for tomorrow, so turning it on in the evening
  does not send a morning briefing at once.

**What it says: the history only.**

- It counts the last 24 hours with the briefing of M59: tasks done and failed, and now waiting
  for the owner, running and queued. Nothing is made up and no model is asked, so it costs
  nothing.
- It is a notification of the new kind `daily_briefing`. The default is "Inbox and devices", so
  it goes to devices through Web Push (M62). Its body holds the counts. The app and the service
  worker put them in words in the device's language ("9 done · 2 waiting for you"), with the same
  texts; a test checks they match.
- Its priority is high when something failed or waits for the owner, and normal otherwise. It
  links to the home page.

**Voice.**

- A new server frame, `announce {id, text, language}`, goes to every connected voice satellite
  of the owner.
- The text is a short sentence in the owner's language. It only names counts that are not zero:
  "Your daily briefing. Since yesterday: 9 done, 1 failed and 2 tasks wait for you."
- The satellite says it once it is quiet: never over its own reply, and never while it listens to
  a request. If it stays busy for a minute, it drops the briefing, so an old one is not said much
  later. The microphone is muted while it speaks, as with every reply.
- The owner can turn speaking off.

## Consequences

- One notification a day at most, and only when the owner turns it on. It is off by default.
- The audit log notes `briefing.daily` with the counts and how many satellites said it.
- An older voice satellite ignores the new frame: it keeps working, it just does not speak the
  briefing.
