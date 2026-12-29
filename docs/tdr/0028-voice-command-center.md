# TDR 0028 — Voice command center: a voice satellite on the Command Center

Status: Accepted (2026-12-18)

## Context

The owner wants to talk to the Command Center like a personal assistant: say a wake word, ask
or order something, hear the answer, and have the work done (spec §5.5–5.6, §17, §22 "Voice").
M21 (TDR 0026) gave chats dictation and reading aloud in the browser, but the browser cannot
listen for a wake word, Chrome may send dictation audio to Google, and on-device voices for
Dutch are poor.

OpenUltron (Apache 2.0, a fork of Stanford's OpenJarvis) already has the missing parts in Python:
an offline wake word (openWakeWord), offline speech-to-text (faster-whisper), a voiceprint so it
answers only its owner (WeSpeaker), speech output, and Pilot, which operates Windows apps
through UI Automation. It also uses OmniRoute to reach free cloud models.

## Decision

**The Command Center stays the brain; a voice satellite becomes its ears and mouth.** We do not
merge OpenUltron into this repository. It is Python and carries the whole OpenJarvis framework;
merging would double the architecture this project already has (agents, routing, approvals,
audit, budgets).

1. **Models through OmniRoute** (M23, TDR 0029): OmniRoute becomes a provider like Anthropic and
   Ollama, so free models are routed, budgeted and audited like the others.
2. **Voice satellite** (M24): a small Python program on the owner's computer, reusing
   OpenUltron's voice components with attribution (NOTICE). It is the spec's Interactive Desktop
   Agent (§10.6): it pairs and connects out exactly like the local agent (TDR 0011), so the same
   device tokens, revocation and audit apply. Audio and the voiceprint never leave the computer;
   only the recognised text is sent, as TDR 0026 decided for the browser.
3. **Spoken commands become actions under the existing rules** (M25): a fast intent step decides
   between a reply, an agent run, a plan, a workflow or a quick computer command (volume, open an
   app). Risk decides the confirmation (spec §9.1):
   - low risk runs at once;
   - medium risk asks "shall I?" and accepts a spoken yes;
   - high and critical risk are confirmed on screen (or with Windows Hello, §11.2), never by
     voice alone, because a voice can be imitated or replayed.
4. **Desktop control last** (M26): operating apps by clicking is the fallback the spec ranks last
   (§16 "Integration methods"). It comes after APIs, MCP and CLI tools, runs only in an
   authorised, unlocked session (§10.6), shows in the Live Agent View with pause, stop and
   take-over (§17), and does not record the screen continuously.

**Model choice per job** (spec §7.3, through the existing router):

| Job                             | Model                                                     |
| ------------------------------- | --------------------------------------------------------- |
| Intent and short spoken answers | A fast OmniRoute combo (e.g. Nemotron 3.5 Lightning)      |
| Agents, code, plans, reviews    | Claude Sonnet 5.5; Opus 5.5 for the hardest work          |
| Offline fallback                | A local 7–9B model in Ollama (agents need ≥ 7B, TDR 0017) |
| Speech-to-text                  | faster-whisper (Dutch, English, Croatian), on the device  |
| Speech output                   | On-device; a Dutch voice is evaluated in M24              |

## Alternatives considered

- **Merge OpenUltron into this monorepo:** one product, but two agent frameworks, two routers and
  two permission systems. Rejected.
- **Make OpenUltron the product and drop the Command Center:** loses projects, approvals, audit,
  budgets, worktrees and workflows. Rejected.
- **Voice only in the browser:** no wake word, and audio may leave the computer. Kept for chats
  (TDR 0026); not enough for an assistant.
- **Voice in the local agent (`apps/agent`):** that agent is deliberately plain Node without
  native modules; speech models need Python and native libraries. Rejected for now.

## Consequences

- A second program runs on the computer (the satellite) next to the local agent and OmniRoute.
  A packaged installer is planned with the mobile companion.
- Free cloud models through OmniRoute are routed only to requests their tier allows (TDR 0029).
- The research and mobile milestones move from M23/M24 to M27/M28.
