# Living Roadmap

Statuses: ✅ Completed · 🚧 In progress · 📋 Planned · ⛔ Blocked · 🧪 Experimental · 🗑 Deprecated

## Phase 0 — Repository & Architecture Foundation ✅

| Item                                                          | Status |
| ------------------------------------------------------------- | ------ |
| Repository audit ([repository-audit.md](repository-audit.md)) | ✅     |
| Architecture, component map, data model, security model       | ✅     |
| TDRs 0001–0006                                                | ✅     |
| pnpm monorepo, strict TypeScript, ESLint, Prettier            | ✅     |
| Docker Postgres + pgvector, Drizzle, first migration          | ✅     |
| `/api/health` with DB check, web page showing it              | ✅     |
| Vitest + Playwright smoke tests, CI, gitleaks                 | ✅     |

**Acceptance (verified 2026-12-09; CI to be confirmed on first push):** fresh clone → `pnpm install`, `docker compose -f infra/docker-compose.yml up -d`,
`pnpm db:migrate`, `pnpm dev` shows "API OK / Database OK"; `pnpm check` passes locally and in CI.

## Phase 1 — Core Command Center MVP ✅

| Milestone | Scope                                                                                          | Status |
| --------- | ---------------------------------------------------------------------------------------------- | ------ |
| M1        | Auth (first-user registration, login/logout, sessions), audit, app shell + sidebar, dark theme | ✅     |
| M2        | Projects, workstreams, conversations, inbox, persisted history                                 | ✅     |
| M3        | Secrets store, Anthropic connection, streaming chat with real responses (OpenAI deferred)      | ✅     |
| M4        | Rule-based routing with explanation + override, usage and cost tracking, budgets               | ✅     |
| M5        | Settings (theme, EN/NL), audit viewer, full acceptance e2e incl. restart test                  | ✅     |

## Phase 2 — Local Intelligence & Knowledge ✅

Plan approved 2026-12-09. The local agent runs on the user's computer and connects out to the
server; it alone decides which folders are reachable (TDR 0011). Windows behaviour is tested on a
Windows CI runner.

| Milestone | Scope                                                                                      | Status |
| --------- | ------------------------------------------------------------------------------------------ | ------ |
| M6        | Local agent: pairing, allowed folders, read-only file access, audit, Windows CI            | ✅     |
| M7        | Project resource registry; read-only Obsidian connector (frontmatter, links, backlinks)    | ✅     |
| M8        | Context retrieval in chat (Postgres full-text, English/Dutch) with visible sources         | ✅     |
| M9        | Git (status, history, diffs; writes only after approval); scoped local tasks with limits   | ✅     |
| M10       | Local models via Ollama (no download without OK); local install at localhost (one command) | ✅     |
| M11       | Local embeddings for meaning-based search (moved from M10)                                 | ✅     |

## Phase 3 — Agent Orchestration ✅

Plan approved 2026-12-10. Agents use Claude, or a local model where it is good enough. The owner
approves only merging; until then everything an agent changes stays in its own Git worktree.

| Milestone | Scope                                                                                         | Status |
| --------- | --------------------------------------------------------------------------------------------- | ------ |
| M12       | Agent registry, single read-only agent runs, Activity Center (TDR 0017)                       | ✅     |
| M13       | Code changes in isolated Git worktrees; tests run there; merge only after approval (TDR 0018) | ✅     |
| M14       | Orchestrator: plan → owner approves → agents run in sequence or in parallel (TDR 0019)        | ✅     |
| M15       | Independent review, approvals with risk levels, agent performance (TDR 0020)                  | ✅     |

## Phase 4 — Workflow Studio & Automation ✅

Planned 2026-12-11. Workflows are code in the owner's repositories and run on their computer
without AI. Each new version is approved once; the server can only name a version, never send
code.

| Milestone | Scope                                                                                       | Status |
| --------- | ------------------------------------------------------------------------------------------- | ------ |
| M16       | Workflow engine: scripts in `workflows/`, runs with input and results, approval per version | ✅     |
| M17       | Schedules, webhooks, retry and resume of interrupted runs (TDR 0022)                        | ✅     |
| M18       | Workflow Studio: editor, compare with approved, AI drafts with their own cost (TDR 0023)    | ✅     |
| M19       | Workflow library: export/import, security inspection, approved versions (TDR 0024)          | ✅     |

Cloud execution is deferred until there is a cloud runtime.

## Phase 5 — Advanced Experience ✅

Planned 2026-12-11, local-first. Each milestone is useful on its own.

| Milestone | Scope                                                                                                       | Status |
| --------- | ----------------------------------------------------------------------------------------------------------- | ------ |
| M20       | Live updates (database → server-sent events) and the Live Agent View (TDR 0025)                             | ✅     |
| M21       | Voice in the browser: dictation (opt-in) and replies read by on-device voices (TDR 0026)                    | ✅     |
| M22       | Project overview: what needs you, work, knowledge and AI costs, counted not generated (TDR 0027)            | ✅     |
| M23       | OmniRoute as a provider: combos as models, free cloud models routed by tier (TDR 0029)                      | ✅     |
| M24       | Voice satellite: wake word, on-device speech-to-text, voiceprint and speech, paired (TDR 0030)              | ✅     |
| M25       | Spoken commands: intent to reply, agent, plan, workflow or quick command, confirmed by risk (TDR 0031)      | ✅     |
| M26       | Desktop control as the last resort: operate apps in the Live Agent View, pause/stop/take over (TDR 0037)    | ✅     |
| M27       | Research: web search, checked quotes, exports, save to the vault, repeat on a schedule (TDR 0036)           | ✅     |
| M28       | Mobile companion: phone layout, installable app, badge and notifications for approvals (TDR 0035)           | ✅     |
| M29       | Marketing page: product numbers without tracking, content calendar, pause a project (TDR 0032)              | ✅     |
| M30       | Claude through the owner's subscription: Claude Code as a chat provider (TDR 0033)                          | ✅     |
| M31       | Agents through the Claude subscription: Claude Code as the model, this app runs the tools (TDR 0034)        | ✅     |
| M32       | Decision Registry: proposed by agents, decided by the owner, superseded not rewritten (TDR 0038)            | ✅     |
| M33       | Adaptive project workspace: panels arranged, pinned and saved as layouts, busy ones move up (TDR 0039)      | ✅     |
| M34       | AI orb identity: a 3D orb that follows what the AI does, work as dots around it, simple fallback (TDR 0040) | ✅     |
| M35       | Integrations through MCP: connect servers, Off / Ask first / Allowed per tool, honest catalog (TDR 0041)    | ✅     |
| M36       | Local MCP servers through the computer agent, configured on that computer only (TDR 0042)                   | ✅     |

M23–M26 (planned 2026-12-18) make the Command Center a voice assistant: the Command Center stays
the brain, a voice satellite on the computer becomes its ears and mouth (TDR 0028). Advanced 3D
identity, an adaptive workspace and more application integrations are planned after these, based
on use.

M32–M35 (planned 2026-12-23) finish Phase 5 with what the spec still asks for: project continuity
through a Decision Registry (§6.6), an adaptive project workspace (§5.3), the AI orb identity
(§5.5) and an integration framework (§16). M36 adds MCP servers that run on the owner's computer.
Phase 6 is re-planned once they are done.

## Phase 6 — Infrastructure & Ecosystem ✅

Planned 2026-12-23 from spec §27 (Phase 6) and §12–13, for one owner who runs the Command
Center on their own computer or server. Each milestone is useful on its own.

| Milestone | Scope                                                                                                  | Status |
| --------- | ------------------------------------------------------------------------------------------------------ | ------ |
| M37       | Encrypted backups, each checked by a test restore; schedule, keep, download, restore (TDR 0043)        | ✅     |
| M38       | System health: eight checks with advice, daily low-risk maintenance (TDR 0044)                         | ✅     |
| M39       | Self-hosting: one image and Compose file, HTTPS through Caddy, updates step by step (TDR 0045)         | ✅     |
| M40       | Developer SDK: personal access tokens (read or write, with an end date) and @acc/sdk (TDR 0046)        | ✅     |
| M41       | Plugins: packaged agents, workflows and integrations, inspected and approved like workflows (TDR 0047) | ✅     |

Not planned until the owner asks for them: multi-user collaboration and a marketplace (both
change the single-owner security model) and cloud infrastructure management (needs a cloud
runtime).

## Phase 7 — Visual Experience ✅

Planned 2026-12-23 from spec §5.4 (the AI chooses the best form for its output) and §18
(results and artifacts), at the owner's request. Each milestone is useful on its own; a reply
only describes what to show, and the app draws it, so no reply runs code in the page.

| Milestone | Scope                                                                                                                      | Status |
| --------- | -------------------------------------------------------------------------------------------------------------------------- | ------ |
| M42       | Rich replies: Markdown with tables, coloured code and choice buttons, rendered safely (TDR 0048)                           | ✅     |
| M43       | Diagrams and charts: flowcharts and charts the AI describes, drawn by the app, also on a phone (TDR 0049)                  | ✅     |
| M44       | 3D explanations: a 3D viewer for scenes the AI describes and for glTF, STL and OBJ files, with fallback (TDR 0050)         | ✅     |
| M45       | Result workspace: previews per kind of result, versions, comparing, approval and export (TDR 0051)                         | ✅     |
| M46       | Web answers in chat and voice: the model asks for a search, a separate call answers from the pages with sources (TDR 0052) | ✅     |

## Phase 8 — Spatial Experience ✅

Planned 2026-12-24 from spec §5.2 (a clean landing), §5.5 (the orb) and the owner's approved
design of the Command Center as a quiet 3D world: the orb in the middle, the rest one look away,
and spaces the AI takes the owner to.

| Milestone | Scope                                                                                                                                          | Status |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M47       | Spatial Command Center: a world with water and a dust orb, a place in each direction, edge, keys and compass, flat on small screens (TDR 0053) | ✅     |
| M48       | Spaces: the AI takes the owner into an explanation, analytics, a project, knowledge or an agent, and back (TDR 0054)                           | ✅     |

## Phase 9 — A Personal Assistant ✅

Planned 2026-12-24 at the owner's request: an assistant that feels like a person and does
things, in the spirit of film AI butlers (not a copy of any character or voice). The owner chose
to loosen four rules: safe actions on their own computer need no question, a screen agent's
task is approved once, the AI is less cautious in tone, and small changes to the Command Center
itself may merge after green tests. Spending, sending, deleting and the owner's own rules
(no tracking, AVG, approval before anything goes out) stay as they are.

| Milestone | Scope                                                                                                                                                                                    | Status |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M49       | Personality: a name, butler, friendly or plain, the owner's own wishes; humour, feelings and less needless caution, in chat and voice (TDR 0055)                                         | ✅     |
| M50       | A natural voice: a calm British butler-style voice, interrupting it while it speaks (wake word or stop), the next question answered at once (TDR 0056)                                   | ✅     |
| M51       | Doing things on the computer: open apps, folders, websites and windows, and set the volume, from chat and voice without asking (TDR 0057)                                                | ✅     |
| M52       | Screen agents: make an agent from a conversation that operates the screen; its task is approved once, with stop and take-over at any time (TDR 0058)                                     | ✅     |
| M53       | Changing itself: ask the Command Center for a change; the Developer agent (or Claude Code) makes it in a worktree and runs the check; small changes merge after a green check (TDR 0059) | ✅     |

## Phase 10 — Jarvis: a personal AI operating system ✅

Planned 2026-12-24 at the owner's request: Jarvis takes a request, plans it, hands it to agents,
keeps working in the background, remembers, and reports back. This phase builds on what Phases
3–9 made (plans, agents, workflows, knowledge, voice, the spatial world) and adds no second
system. The owner chose that plans whose steps only read start by themselves, that it runs on
their own computer for now, and that mail and calendar are not connected here. Every milestone is
merged after green CI and the next one starts right away.

| Milestone | Scope                                                                                                                                                                     | Status |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M54       | Tasks: one lifecycle for plans and runs (pending → completed, failed, cancelled, waiting for approval), priority, history; read-only plans start by themselves (TDR 0060) | ✅     |
| M55       | The agent team: Marketing, Data analyst and Personal assistant agents with their own tools; pause, resume and reassign an agent; start a task again (TDR 0061)            | ✅     |
| M56       | Background work: a queue in Postgres, schedules for agents and plans, retries with a limit, time limits, recovery after a restart, a cost ceiling per task                | ✅     |
| M57       | Memory: the owner's facts, lessons from earlier tasks and old conversations; only what is relevant goes to an agent; a page to see, change and delete it                  | ✅     |
| M58       | Notifications: a stored inbox with priority and read/unread, settings per kind, approval requests, optional push to the phone                                             | ✅     |
| M59       | Briefing: "what have you been working on?" and a summary on return, from real history only; agent monitoring with progress and cost                                       | ✅     |
| M60       | The orb and the world: every state on the orb (waiting for approval too); open an agent or a task from the world                                                          | ✅     |
| M61       | Test round: many tasks at once, failing agents, a restart in the middle of a task, security, voice (TDR 0067)                                                             | ✅     |

Added 2026-12-26 at the owner's request, outside the phases: an explanation in the world opens
as separate windows around its 3D model or picture, by itself, and the app's icon and small
marks are the dust ring of the world instead of the old purple ball (TDR 0071).

## Phase 11 — Jarvis on the go ✅

Planned 2026-12-25 at the owner's request ("turn on and go to phase 11"): the Command Center
reaches the owner when they are not at the screen, and they can act from where they are. It
still runs on their own computer; the phone reaches it through Tailscale. Every milestone is
merged after green CI and the next one starts right away.

| Milestone | Scope                                                                                                                                                               | Status |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M62       | Web Push: alerts on the PC and the phone while the app is closed, encrypted for each device; devices in Settings, a test, remove (TDR 0068)                         | ✅     |
| M63       | Act from a notification: approve or decline a plan, try a failed task again, without opening the app (buttons on the notification, checked by the server; TDR 0069) | ✅     |
| M64       | A daily briefing at a time the owner chooses: a short summary from real history, as a notification and spoken by voice when it runs (TDR 0070)                      | ✅     |
| M65       | Quiet hours and bundling: no alerts at night unless urgent; many at once become one (TDR 0073)                                                                      | ✅     |
| M66       | Test round: push on real devices' paths, actions from notifications, quiet hours, security (TDR 0072)                                                               | ✅     |

## Risks

| Risk                              | Mitigation                                                            |
| --------------------------------- | --------------------------------------------------------------------- |
| Scope creep                       | Phase gates with acceptance criteria; nothing starts before its phase |
| Windows parts untestable on Linux | Platform-neutral core; Windows runner before Phase 2 Windows work     |
| Provider terms / access           | Official APIs and user keys only                                      |
| Model cost                        | Budgets and hard limits in M4, before heavier features                |
| Obsidian data safety              | Read-only first; writes only with diff + approval                     |
| Single developer                  | Docs and TDRs kept current                                            |
