# TDR 0026 — Voice in the browser

Status: Accepted (2026-12-11)

## Context

Phase 5 · M21 (spec Phase 5: "Voice"). The owner wants to speak to their chats and hear the
replies. Audio is personal data, and the Command Center sends nothing to a provider that the
owner did not choose.

## Decision

**Everything happens in the browser, through the Web Speech API.** The server does not receive,
store or forward audio.

**Settings per device.** Dictation, reading aloud and the voice are stored in the browser
(`localStorage`). Each computer has its own voices and microphone, and the owner may want voice
on one and not on another. Both are off by default.

**Dictation is opt-in and honest about where the audio goes.** Where the browser offers
on-device recognition (`processLocally`), it is always requested, and Settings says the audio
stays on the computer. Where it does not, Settings says the browser may send the audio to its own
speech service (Chrome: Google), so the owner can decide before turning it on. Dictated text only
fills the message box; nothing is sent until the owner sends it.

**Speech uses only on-device voices.** Only voices marked `localService` are offered and used,
so a reply is never sent anywhere to be spoken. Code blocks, links and markup are left out of
what is spoken. A finished reply is read aloud when the owner asked for that, and every reply
has a "Read aloud" button.

## Consequences

- No new server surface and no cost.
- On browsers without on-device recognition, dictation depends on the browser maker's service.
  The owner is told before turning it on. Local speech-to-text (for example Whisper through a
  local runtime) can be added later behind the same composer button.
- Without an on-device voice for the language, reading aloud is unavailable and Settings says
  so.
