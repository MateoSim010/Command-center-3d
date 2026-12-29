# TDR 0031 — Spoken commands

Status: Accepted (2026-12-19)

## Context

M25 (TDR 0028): spoken requests should do things, not only answer: start an agent, make a plan,
run a workflow, say what needs the owner, and control the computer. Decisions by the owner:
recognise commands with **fixed phrases for quick things and AI for the rest**, and cover
**agents and plans, workflows, status questions and computer commands**. Spec §9.1 decides what
needs confirming.

## Decision

**Where each command is recognised and carried out**

| Command                                        | Recognised by                   | Carried out by                    | Risk   | Confirmation                 |
| ---------------------------------------------- | ------------------------------- | --------------------------------- | ------ | ---------------------------- |
| Volume, media keys, open a listed app, lock    | Fixed phrases, on the satellite | The satellite                     | Low    | None; reported for the audit |
| "What needs me?", "How is project X going?"    | Fixed phrases, on the server    | The project overview (M22)        | Low    | None (read only)             |
| Start an agent, make a plan, run a workflow    | AI picks a tool, on the server  | The agent, plan, workflow service | Medium | Spoken "yes"                 |
| Merging, Git writes, anything high or critical | —                               | Not by voice                      | High   | On screen only (unchanged)   |

**Fixed phrases** (Dutch, English, Croatian) need no model, cost nothing and work offline.
Computer commands never leave the satellite: it parses them, carries them out from a fixed list
(`apps/voice/src/acc_voice/pc.py`) and sends an `action` frame that the server audits as
`voice.pc_action`. "Open …" only starts apps the owner listed in the satellite's settings.

**AI for actions.** A request with an action word ("start", "draai", "maak een plan", "run",
"pokreni", …) goes to a model with three tools — `start_agent`, `make_plan`, `run_workflow` —
and lists of the owner's projects, agents and workflows. Routing asks for at least the
"balanced" tier; the call is budget-checked, audited (`source: "voice-command"`) and its usage
recorded. The server then checks every name the model chose against the database (tolerant of
how speech recognition spells names), and refuses unknown names or workflow versions that are
not approved. The model can only propose; nothing runs yet.

**Confirmation by voice.** Jarvis asks "Shall I start the Researcher on project Website, with
the task: …?" and keeps the proposal for that satellite for 30 seconds. The satellite listens
for a follow-up without the wake word, so the owner just says "yes" or "no". Yes carries it out
through the same service as the app (limits, budgets and the audit log apply unchanged, plus
`voice.command`); no cancels; anything else drops the proposal and is handled as a new request.
A plan still waits for the owner's approval in the Activity Center before it starts.

**Everything is in the conversation.** Questions, confirmations and status answers that no model
wrote are stored as assistant messages in the satellite's conversation, so the voice history
reads like a chat.

## Alternatives considered

- **AI for everything:** every request, even "louder", would go to a cloud model; slower, costs
  tokens, and less predictable. The owner's small local model (2B) cannot pick tools reliably.
- **Fixed phrases for everything:** agents and workflows have free names and tasks; a grammar
  for them would be brittle.
- **A separate confirmation protocol frame:** the follow-up window already lets "yes" reach the
  server as an ordinary utterance; no new state on the satellite.
- **Computer control by the server through the satellite:** a round trip for something the
  satellite can decide alone; the fixed list on the computer is also the stronger boundary.

## Consequences

- Volume is set with the Windows volume keys (2% per step); exact levels on other systems and
  macOS/Linux computer commands are later work.
- Agents that change files get the project's repository only when it has exactly one; otherwise
  the owner starts them in the app.
- Choosing an action uses a model of at least the balanced tier when one is connected; with only
  small free models the choice may fail, and Jarvis then asks to name agent, project and task.
