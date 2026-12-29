# TDR 0056 — A natural voice and interrupting it

Status: Accepted (2026-12-24)

## Context

The owner wants talking to the assistant to feel natural: a voice that suits its butler-like
manner (TDR 0055), and being able to talk over it, as with a person. They asked for the voice
of a film character; that voice belongs to a real actor and is not imitated. The satellite
(TDR 0030) already spoke each sentence as soon as it was written and took a follow-up question
without the wake word for eight seconds, but its microphone was off while it spoke, so it could
not be stopped by voice.

## Decision

**A calm British voice.** English replies use the Piper voice `en_GB-alan-medium` by default.
A config that still has the old default (`en_US-lessac-medium`) gets the new one; a voice the
owner chose stays. `pnpm voice set-voice <nl|en|hr> <voice>` picks any Piper voice (checked
against the Piper naming pattern; downloaded on first use). Dutch and Croatian keep their voices.

**Interrupting.** While the satellite speaks, the microphone no longer goes deaf: requests are
still not taken (it never answers itself), but a second segmenter listens for an interruption.

- It only counts speech louder than `barge_in_level` (0.02, above the reply heard from the
  speakers), and cuts bursts after 3 seconds, so it hears the owner even while the reply goes on.
- A burst interrupts only when it is the owner's voice (voice ID, when learned) and holds the
  wake word or is a plain "stop". The assistant's own voice is neither.
- It stops the sound at once and drops the sentences still queued. A request said with the wake
  word ("Jarvis, what time is it?") is answered next, without the wake word again; the wake word
  alone opens the follow-up window.
- `pnpm voice interrupt on|off [--level]` turns it off or makes it less sensitive; with a
  headset the level can be lower.

**In the browser**, starting dictation or sending a message stops a reply being read aloud.

## Alternatives

- **Any speech interrupts.** More natural, but with speakers the reply itself would stop the
  reply; echo cancellation is not reliable across Windows microphones. The wake word and voice
  ID keep it predictable.
- **A cloud voice with emotion.** Sounds richer, but sends every reply to another service and
  costs money; Piper stays local and free.

## Consequences

- The owner can stop a long answer or change the question without waiting.
- On loud speakers without a headset, the level may need raising; the README says how.
- The reply's text still arrives in full in the Voice conversation, even when its speech was cut.
