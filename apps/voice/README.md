# Voice satellite

Talk to the AI Command Center: say **"Jarvis"** and your question, and hear the answer. See
[TDR 0030](../../docs/tdr/0030-voice-satellite.md).

- Speech is recognised **on this computer** (Parakeet v3, the model Handy also offers). Only
  the recognised text is sent to the Command Center; audio and your voiceprint never leave it.
- Replies come from the Command Center's normal routing, budgets and audit log, and are kept
  in a conversation in your inbox ("Voice · <name>").
- Replies are spoken in the language you asked in: Dutch, English or Croatian.
- The daily briefing (Settings → Daily briefing) is said out loud when the satellite runs. It
  waits until the satellite is quiet, and is dropped if it stays busy for a minute.

## Set up

Needs [uv](https://docs.astral.sh/uv/) and a microphone. Run these from the repository root:

```bash
pnpm voice pair http://localhost:3000 ABCD-EFGH   # code from Settings → Devices → Pair a computer
pnpm voice learn-voice                            # optional: answer only your voice
pnpm voice start
```

The first start downloads the speech model (about 670 MB) and, per language, a voice (about
60 MB each). Then say "Jarvis" followed by your question. After an answer you can ask a follow-up
without the wake word for a few seconds. Say "Jarvis, stop" to stop it talking.

| Command                              | What it does                                            |
| ------------------------------------ | ------------------------------------------------------- |
| `pnpm voice pair <url> <code>`       | Pair with a one-time code                               |
| `pnpm voice start`                   | Listen and answer                                       |
| `pnpm voice status`                  | Show the pairing, voices and whether voice ID is on     |
| `pnpm voice say "Hoi" --language nl` | Test a voice                                            |
| `pnpm voice set-voice en <voice>`    | Choose a Piper voice for a language                     |
| `pnpm voice interrupt on\|off`       | Talking over it (add `--level 0.04` if it stops itself) |
| `pnpm voice learn-voice`             | Read three sentences so it answers only you             |
| `pnpm voice forget-voice`            | Answer every voice again                                |
| `pnpm voice microphones`             | List microphones (set `microphone` in the settings)     |
| `pnpm voice test-mic`                | Show how loud it hears you and what it understands      |

Settings are in `~/.acc-voice/config.json`: the wake word, the default language, a Piper voice
per language, the microphone, `mic_level` (how loud speech must be; lower it for a quiet
microphone) and the voice ID threshold.

**Nothing happens when you say "Jarvis"?** Run `pnpm voice test-mic`. A Bluetooth headset often
delivers no sound to other programs while it plays music; the satellite then says "No sound
from …". Choose another microphone (part of its name in `microphone`), or lower `mic_level` when
the level stays below the threshold. Removing the satellite in Settings →
Devices stops it at once.

## Commands

Besides questions, Jarvis carries out commands (TDR 0031), in Dutch, English or Croatian:

| Say                                                        | What happens                                     |
| ---------------------------------------------------------- | ------------------------------------------------ |
| "What needs me?", "How is project Website going?"          | Approvals, running agents, plans and failures    |
| "Start the Researcher on project Website: compare hosting" | Asks "Shall I …?"; a spoken yes starts the agent |
| "Make a plan for the launch of Website"                    | Asks first; the plan still needs your approval   |
| "Run the backup workflow"                                  | Asks first; only an approved version runs        |
| "Volume 30", "louder", "quieter", "mute"                   | Done at once on this computer                    |
| "Pause", "next song", "previous"                           | Media keys                                       |
| "Open calculator", "open Spotify"                          | Only apps listed under `apps` in the settings    |
| "Lock the screen"                                          | Locks Windows                                    |

Add your own apps to `apps` in `~/.acc-voice/config.json`, for example
`"spotify": "spotify:"` or `"mail": "https://mail.google.com"`. Computer commands are reported
to the Command Center's audit log. Merging code, Git writes and other high-risk actions are never
done by voice; confirm those on screen.

## Languages and voices

| Language | Recognition | Voice (Piper)                   | Notes                                                                                                                                      |
| -------- | ----------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Dutch    | Parakeet v3 | `nl_NL-ronnie-medium`           |                                                                                                                                            |
| English  | Parakeet v3 | `en_GB-alan-medium`             | A calm British voice (M50); the earlier default `en_US-lessac-medium` is replaced unless you chose it yourself.                            |
| Croatian | Parakeet v3 | `sr_RS-serbski_institut-medium` | Piper has no Croatian voice: the Serbian one reads the reply converted to Cyrillic. Short Croatian requests are sometimes heard as Polish. |

## Interrupting it

While it speaks, say "Jarvis" or "stop" to cut it short; "Jarvis, …" with a new question is
answered next (TDR 0056). Only your voice counts (after `learn-voice`), and only when it is
louder than the reply from the speakers (`barge_in_level`, 0.02). A headset works best; raise the
level if it stops itself.

## Development

```bash
cd apps/voice
uv sync                 # without the audio packages: enough for the tests
uv run pytest
uv run ruff check src tests && uv run ruff format --check src tests
```
