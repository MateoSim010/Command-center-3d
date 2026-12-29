# TDR 0030 — The voice satellite

Status: Accepted (2026-12-19)

## Context

M24 (TDR 0028): the owner talks to the Command Center with a wake word and hears the reply. The
browser cannot listen for a wake word, so a program on the owner's computer does the listening.
Decisions by the owner: the wake word is **"Jarvis"**, and replies are spoken **in the language
of the question** (Dutch, English, Croatian).

## Decision

**Python, in `apps/voice`, managed with uv.** Speech models and audio libraries live in Python.
It is the first Python code in the monorepo (spec §26 names Python for AI components):
`pnpm voice …` runs it from the repository root, and CI has a `voice` job (ruff and pytest). The
microphone, speech models and voices are an optional `audio` extra, so the tests need none of
them.

**Paired like the local agent, but a different kind of device.** A device now has a `kind`
(`agent` or `voice`). Pairing uses the same one-time codes; a satellite pairs with
`kind: "voice"`. Each kind may only open its own connection: a satellite's token is refused on
`/api/v1/agent/connect` and cannot reach files, and an agent's token is refused on the voice
endpoint. Removing a satellite closes its connection at once.

**Protocol** (`packages/contracts/src/voice.ts`): JSON frames on `/api/v1/voice/connect`. The
satellite sends `hello` with its token, then `utterance` (id, text, detected language) and
`stop`. The server answers `welcome`, then per utterance `reply.start`, `reply.delta`… and one of
`reply.done` / `reply.error`. **Audio never crosses it**, only recognised text (TDR 0026). One
reply at a time per satellite; a closed connection stops the reply.

**Same pipeline as chat.** The reply logic moved from the chat route into a shared responder
(`modules/chat/responder.ts`): routing, hard budgets before any tokens, retrieval, audit,
streaming and usage. A voice request is stored as a user message in the satellite's own inbox
conversation ("Voice · <name>"), so everything said can be read, continued and audited in the
app. Spoken replies get their own instructions: short, plain sentences, no Markdown, in the
language that was heard. The audit log gets `voice.utterance` (device, length, language — never
the words) and `ai.request` with `source: "voice"`.

**On the computer:**

| Part               | Choice                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Speech recognition | NVIDIA **Parakeet TDT 0.6B v3** (ONNX, int8, CPU) through `onnx-asr`                             |
| Wake word          | The same model: a burst of speech that starts with "Jarvis" (or close to it)                     |
| Language           | Guessed from the recognised words (nl/en/hr), else the default (`nl`)                            |
| Voice ID           | WeSpeaker ResNet34, adapted from OpenUltron (Apache 2.0, see `apps/voice/NOTICE`)                |
| Speech             | **Piper**: `nl_NL-ronnie`, `en_US-lessac`; Croatian through `sr_RS-serbski_institut` in Cyrillic |

Parakeet v3 replaces faster-whisper from TDR 0028: it is the model the owner already chose in
Handy, knows Dutch, English and Croatian, and recognised test sentences word for word in about
0.5 s on the CPU. Using it for the wake word too means one model instead of two.

**Behaviour.** The microphone is muted while the satellite speaks, so it never answers itself.
Speech is cut into bursts by loudness against a noise floor that follows the room. "Jarvis"
alone makes it answer "Ja?" and take the next sentence as the request; after a reply a follow-up
needs no wake word for eight seconds. "Jarvis, stop" stops speaking. The reply is spoken
sentence by sentence while it is still being written.

## Alternatives considered

- **Whisper (faster-whisper) for recognition:** works, but a second model for the wake word, and
  slower on the CPU. Parakeet does both.
- **A dedicated wake word model (openWakeWord):** needs a trained model per word; recognising
  the word with the speech model lets the owner pick any name.
- **Kokoro for speech (as OpenUltron):** better English, but no Dutch or Croatian.
- **Handy's own model files:** GGUF for Handy's engine (transcribe.cpp), which has no Python
  binding; the same model in ONNX form is used instead.
- **Satellite inside `apps/agent`:** that agent is plain Node without native modules (TDR 0011).

## Consequences

- **Croatian is the weakest language.** Piper has no Croatian voice; the Serbian voice reading
  Cyrillic was understandable in a round trip, Latin was not. Parakeet sometimes writes short
  Croatian sentences with Polish spelling. Both can be swapped per language in the settings.
- The first start downloads about 670 MB (speech model) and about 60 MB per voice.
- Voice requests do not yet start agents, workflows or computer actions; that is M25, under the
  approval rules of TDR 0028.
- Voice ID is off until the owner runs `learn-voice`; without it every voice is answered.
