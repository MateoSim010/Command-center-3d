# Technical Decision Records

One file per significant technology or architecture decision (spec §26). Format: context, decision,
alternatives, consequences. A superseded TDR is kept and marked, never deleted.

| #                                              | Title                                                          | Status   |
| ---------------------------------------------- | -------------------------------------------------------------- | -------- |
| [0001](0001-typescript-pnpm-monorepo.md)       | TypeScript in a pnpm workspace monorepo                        | Accepted |
| [0002](0002-react-vite-frontend.md)            | React + Vite single-page frontend                              | Accepted |
| [0003](0003-fastify-modular-monolith.md)       | Fastify modular monolith backend                               | Accepted |
| [0004](0004-postgres-drizzle.md)               | PostgreSQL + pgvector with Drizzle ORM                         | Accepted |
| [0005](0005-session-auth.md)                   | Server-side session authentication                             | Accepted |
| [0006](0006-envelope-encrypted-secrets.md)     | Envelope-encrypted secret storage                              | Accepted |
| [0007](0007-frontend-libraries.md)             | Frontend libraries: React Router, TanStack Query, Tailwind     | Accepted |
| [0008](0008-ai-providers-and-streaming.md)     | AI providers and streaming chat                                | Accepted |
| [0009](0009-routing-usage-budgets.md)          | Rule-based routing, usage tracking and budgets                 | Accepted |
| [0010](0010-settings-i18n-audit-viewer.md)     | Settings, interface language and the audit viewer              | Accepted |
| [0011](0011-local-agent.md)                    | Local agent: pairing, connection and path-scoped access        | Accepted |
| [0012](0012-resources-and-knowledge-index.md)  | Linked resources and the read-only knowledge index             | Accepted |
| [0013](0013-context-retrieval-in-chat.md)      | Context retrieval in chat with visible sources                 | Accepted |
| [0014](0014-git-tasks-and-approvals.md)        | Git, local tasks and approvals                                 | Accepted |
| [0015](0015-local-models-and-local-install.md) | Local models (Ollama) and the local install                    | Accepted |
| [0016](0016-meaning-based-search.md)           | Meaning-based search with local embeddings                     | Accepted |
| [0017](0017-agents-and-runs.md)                | Agents, runs and the Activity Center                           | Accepted |
| [0018](0018-agent-worktrees.md)                | Agent changes in isolated Git worktrees                        | Accepted |
| [0019](0019-orchestrator-plans.md)             | Orchestrator: plans the owner approves                         | Accepted |
| [0020](0020-review-risk-performance.md)        | Independent review, risk levels and agent performance          | Accepted |
| [0021](0021-workflows.md)                      | Workflows: scripts that run on your computer without AI        | Accepted |
| [0022](0022-workflow-triggers.md)              | Workflow triggers: schedules, webhooks, retry and resume       | Accepted |
| [0023](0023-workflow-studio.md)                | Workflow Studio: edit, compare, write with AI                  | Accepted |
| [0024](0024-workflow-library.md)               | Workflow library: export, import, inspection, versions         | Accepted |
| [0025](0025-live-updates.md)                   | Live updates and the Live Agent View                           | Accepted |
| [0026](0026-voice.md)                          | Voice in the browser                                           | Accepted |
| [0027](0027-project-overview.md)               | Project intelligence: the project overview                     | Accepted |
| [0028](0028-voice-command-center.md)           | Voice command center: a voice satellite                        | Accepted |
| [0029](0029-omniroute-provider.md)             | OmniRoute as a provider                                        | Accepted |
| [0030](0030-voice-satellite.md)                | The voice satellite                                            | Accepted |
| [0031](0031-spoken-commands.md)                | Spoken commands                                                | Accepted |
| [0032](0032-marketing.md)                      | Marketing page: product numbers, calendar and pause            | Accepted |
| [0033](0033-claude-subscription-provider.md)   | Claude through the owner's subscription                        | Accepted |
| [0034](0034-subscription-agents.md)            | Agents through the Claude subscription                         | Accepted |
| [0035](0035-mobile-companion.md)               | Mobile companion                                               | Accepted |
| [0036](0036-research.md)                       | Research on the web                                            | Accepted |
| [0037](0037-desktop-control.md)                | Desktop control as the last resort                             | Accepted |
| [0038](0038-decision-registry.md)              | Decision Registry                                              | Accepted |
| [0039](0039-adaptive-project-workspace.md)     | Adaptive project workspace                                     | Accepted |
| [0040](0040-ai-orb-identity.md)                | AI orb identity                                                | Accepted |
| [0041](0041-integrations-mcp.md)               | Integrations through MCP                                       | Accepted |
| [0042](0042-local-mcp-servers.md)              | Local MCP servers through the computer agent                   | Accepted |
| [0043](0043-backups.md)                        | Encrypted, restore-checked backups                             | Accepted |
| [0044](0044-system-health.md)                  | System health and low-risk maintenance                         | Accepted |
| [0045](0045-self-hosting.md)                   | Self-hosting with Docker Compose                               | Accepted |
| [0046](0046-api-tokens-sdk.md)                 | Personal access tokens and a typed client                      | Accepted |
| [0047](0047-plugins.md)                        | Plugins                                                        | Accepted |
| [0048](0048-rich-replies.md)                   | Rich replies                                                   | Accepted |
| [0049](0049-diagrams-charts.md)                | Diagrams and charts in replies                                 | Accepted |
| [0050](0050-3d.md)                             | 3D explanations and 3D model files                             | Accepted |
| [0051](0051-result-workspace.md)               | Result workspace                                               | Accepted |
| [0052](0052-web-answers.md)                    | Web answers in chat and voice                                  | Accepted |
| [0053](0053-spatial-command-center.md)         | Spatial Command Center                                         | Accepted |
| [0054](0054-spaces.md)                         | Spaces                                                         | Accepted |
| [0055](0055-personality.md)                    | Assistant personality                                          | Accepted |
| [0056](0056-voice-interrupt.md)                | A natural voice and interrupting it                            | Accepted |
| [0057](0057-computer-quick-actions.md)         | Quick actions on the computer                                  | Accepted |
| [0058](0058-screen-tasks-from-chat.md)         | Screen tasks from a conversation                               | Accepted |
| [0059](0059-self-change.md)                    | Changing the Command Center itself                             | Accepted |
| [0060](0060-tasks.md)                          | Tasks: one lifecycle for plans and runs                        | Accepted |
| [0061](0061-agent-team.md)                     | The agent team: Marketing, Data analyst and Personal assistant | Accepted |
| [0062](0062-background-work.md)                | Background work: a queue, schedules, retries and limits        | Accepted |
| [0063](0063-memory.md)                         | Memory: what the assistant and the agents remember             | Accepted |
| [0064](0064-notifications.md)                  | Notifications: a stored inbox                                  | Accepted |
| [0065](0065-briefing-and-monitoring.md)        | Briefing and agent monitoring, from the history only           | Accepted |
| [0066](0066-orb-waiting-and-world-tasks.md)    | The orb waits, and the world opens tasks and agents            | Accepted |
| [0067](0067-phase-10-test-round.md)            | Phase 10 test round                                            | Accepted |
| [0068](0068-web-push.md)                       | Web Push: alerts while the app is closed                       | Accepted |
| [0069](0069-notification-actions.md)           | Acting from a notification                                     | Accepted |
| [0070](0070-daily-briefing.md)                 | The daily briefing                                             | Accepted |
| [0071](0071-explanation-windows.md)            | Explanations in windows, and the ring as the mark              | Accepted |
| [0072](0072-phase-11-test-round.md)            | Phase 11 test round                                            | Accepted |
| [0073](0073-quiet-hours-and-bundling.md)       | Quiet hours and bundling                                       | Accepted |
