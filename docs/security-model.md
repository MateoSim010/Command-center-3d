# Security Model

Spec reference: §9, §10, §11. Principle: **controls are enforced by code and infrastructure,
never by prompts or UI alone** (Rule 5, Rule 6).

## Trust boundaries

| Boundary                       | Trust                    | Control                                                                                                                                                                                       |
| ------------------------------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser → server               | Untrusted input          | Zod validation, session cookie, CSRF header, rate limits                                                                                                                                      |
| Server → Postgres              | Trusted, least privilege | Separate DB credentials per environment                                                                                                                                                       |
| Server → AI providers          | Untrusted output         | Output is data: sanitized rendering, never executed as code                                                                                                                                   |
| Retrieved content (M8)         | Untrusted                | Fenced as `<project_notes>` data, closing tags neutralised; system prompt says never instructions                                                                                             |
| Local agent → server (M6)      | Authenticated device     | Outbound-only connection, device token, agent-side path guard                                                                                                                                 |
| Voice satellite → server (M24) | Authenticated device     | Outbound-only, its own device kind and endpoint; text only, never audio; same budgets and audit as chat                                                                                       |
| Changes on the computer (M9)   | Owner-approved only      | Agent config must allow it **and** each operation is approved once in the app (TDR 0014)                                                                                                      |
| Agents (Phase 3)               | Untrusted code paths     | Each agent's own tool list, checked by the server; file changes only in a separate Git worktree; no raw secrets. No OS sandbox: approved workflows and tasks run with the owner's permissions |

## Controls

All controls below are implemented. Limits that remain are named where they apply.

1. **No secrets in Git.** `.env` is gitignored; `.env.example` documents variables. CI runs gitleaks.
2. **Configuration validation.** Server refuses to start with missing/weak configuration
   (for example a master key shorter than 32 bytes).
3. **Network exposure.** Server binds to `127.0.0.1` by default. Binding elsewhere is explicit.
4. **Authentication (M1).** Argon2id password hashing (Node built-in, TDR 0005); random 256-bit session tokens, only a SHA-256
   hash is stored; `HttpOnly`, `SameSite=Lax`, `Secure` (over HTTPS) cookies; sliding expiry;
   login rate limiting; registration closes after the first user (single-user MVP).
5. **CSRF.** State-changing requests require the custom header `x-acc-request: 1` that browsers cannot send cross-site
   without CORS approval, and CORS only allows the configured web origin.
6. **Secrets (M3).** Envelope encryption: each secret gets a random data key (AES-256-GCM); the data
   key is wrapped with the master key (`MASTER_KEY`, 32 random bytes, required at startup). Owner and
   purpose are bound in as additional authenticated data. The master key is replaceable with an OS
   keychain or KMS (`KeyProvider` interface). Keys are verified with the provider before storage.
   Decrypted secrets are used only on the server, by the modules that own them: AI providers, web
   search, integrations, push messages and the marketing connection. They are never returned to
   the client or written to logs or audit metadata; for API keys the UI sees only the last four
   characters.
   Losing `MASTER_KEY` means stored keys must be re-entered; it is not recoverable by design.
7. **Audit (M1+).** Logins, failed logins, provider connect/replace/remove, and every request that
   sends conversation content to an external provider (`ai.request`: provider, model, message
   count — never the content) write `audit_events`. Budget alerts, settings changes and project
   and conversation changes are audited too. Every event carries an `owner_id`, so system events
   (budget alerts, failed logins for the owner's email) appear in the owner's log at
   **Settings → Audit log**; the log is read-only in the UI and API.
8. **Dependencies.** Lockfile committed; `pnpm audit` and gitleaks in CI.
9. **Logging.** Request logs exclude bodies, cookies, and authorization headers.
10. **Local agent (Phase 2 · M6, TDR 0011).**
    - _Pairing:_ a one-time code (8 characters, 10 minutes, single use, stored as a hash) is
      exchanged for a 256-bit device token; only the token's SHA-256 hash is stored. The pairing
      endpoint is rate-limited. Removing a device revokes the token and closes its connection.
    - _Connection:_ the agent connects out over WebSocket and sends the token in its first frame;
      the computer needs no open ports. One live connection per device.
    - _Allowed folders_ are defined only in the agent's config file on the user's computer; the
      server can see them but cannot add or widen them.
    - _Path guard (enforced by the agent):_ requests name a folder and a relative path. Absolute
      paths, drive letters, UNC paths, `..` segments and NUL bytes are refused; symlinks and
      junctions are resolved and refused when their real location is outside the folder.
      Credential files (`.env*`, keys, `.ssh`, `.git`, …) are never listed or read.
    - _Limits:_ read-only in M6; text files up to 1 MB; requests time out after 15 seconds.
    - _Audit:_ every listing and read (`local.list`, `local.read`: device, folder, path — never the
      content) and every refusal (`local.denied`) is logged, as are pairing and removal.
    - _Linked resources (M7):_ only folders inside an allowed root can be linked, and the agent
      checks them. Syncing reads `.md` (and for plain folders `.txt`) files through the same
      guard; Obsidian's `.obsidian` and `.trash` folders are skipped. Linking, syncing, unlinking
      and opening a note are audited (`resource.*`); note content is never put in audit metadata.
      Search is scoped to one project unless "All projects" is chosen explicitly.
    - _Context in chat (M8):_ in project conversations, up to 6 relevant note sections (≤ 7,000
      characters) from the synced index are sent to the AI provider with the question. They are
      fenced as data, and a note cannot close the fence. Nothing is sent for inbox conversations
      or when "Use project notes" is off. The `ai.request` audit event lists which notes were
      sent (folder and path), never their text, and each reply shows its sources.
    - _Git and tasks (M9):_ reads (status, history, diffs) go through the same path guard;
      excluded files are hidden from status and refused for diffs and commits. Every change
      needs two gates: the agent's own config must allow it (`git-write` per folder; tasks
      defined only there), and the owner approves the exact operation in the app, which runs it
      once. Commits are bound to the reviewed HEAD and file hashes; pushes are never forced;
      pulls are fast-forward only; hooks, external diff tools and password prompts are off.
      Tasks run without a shell, with a scrubbed environment, a time limit (≤ 1 hour, whole
      process tree stopped), output capped at 256 KB, and at most two at a time. Requests,
      decisions and outcomes are audited (`approval.*`, `git.*`, `task.run`).
    - _Local models (M10):_ Ollama is connected by address (http/https only, no credentials in
      the URL); the server talks to it directly, so conversations sent to a local model never
      leave the user's network. Models are downloaded only on an explicit request carrying
      `confirmed: true`, which the app sends after the owner confirmed the name and size;
      downloads and removals are audited (`provider.model_pull`, `provider.model_delete`).
    - _Meaning-based search (M11):_ embeddings of note sections are computed only by a
      connected _local_ provider (Ollama); cloud providers are never asked, so note text is
      not sent anywhere to be embedded. Turning it on or off is audited
      (`settings.embedding_model`); turning it off deletes the stored embeddings. Vectors are
      queried only within the owner's own resources, exactly like the word index.
    - _Agents (M12):_ an agent can only call the tools on its own list, and only the owner can
      change that list (through the API; nothing in a run can). Tools are read-only code: every
      input is validated before it runs, paths must be relative without `..`, and every folder
      must belong to the run's project and be allowed by the local agent. Tool output is capped
      at 20,000 characters. Runs are limited in steps (≤ 50), cost (≤ $20) and time (15 min),
      at most 3 at once, and the monthly budgets are checked before every step. Creating,
      changing and deleting agents and starting, stopping and finishing runs are audited
      (`agent.*`).
    - _Agent changes (M13):_ an agent that changes files works only in a Git worktree that the
      local agent creates in its own data folder, never inside an allowed folder, and only for a
      repository whose folder allows Git writes on the computer. The local agent checks every
      path: relative, no `..`, no excluded names (`.git`, `.env`, keys…), no links leading out,
      and no writing through links. The owner's working copy changes only when they approve the
      `agent.merge` approval. The merge commits exactly the reviewed diff (its SHA-256 is
      checked) and fast-forwards the branch; a conflict or local changes in the way stop it with
      nothing changed. Checks (tests) are the owner's own configured tasks, run in the worktree
      with the usual task limits.
    - _Plans (M14):_ the orchestrator only proposes; nothing runs before the owner approves the
      plan, and the server checks every step (the owner's agents, earlier dependencies only, a
      repository for agents that change files) both for the proposal and for the owner's edits.
      Each step is an ordinary agent run with that agent's tools and limits, and a step after a
      code change starts only once the owner has merged it. Creating, changing, approving,
      canceling and finishing plans are audited (`plan.*`).
    - _Risk and review (M15):_ every approval carries a risk level and its reasons. High risk
      needs an explicit acknowledgement and critical risk typing the repository's name, checked
      by the server against the stored level. Nothing is approved automatically. Proposed merges
      get an independent review that sees no author transcript. Test results in it come only from
      the checks that really ran, and a check before the last edit counts as not run. Reviews and
      ratings are audited (`review.*`, `agent.feedback`).
    - _Workflows (M16):_ off per folder until the owner turns them on in the agent's own config.
      The server names a file and the SHA-256 of the code the owner saw; the agent refuses any
      other content and chooses the interpreter itself. Each new version runs only after the
      owner approves its exact code (high risk, needs acknowledgement), then runs with the task
      limits (time limit, capped output, stop). There is no sandbox yet: approved code runs with
      the owner's permissions. Starting, approving and finishing runs are audited
      (`workflow.*`).
    - _Workflow triggers (M17):_ schedules and webhooks run a workflow's current file, and a
      version that was never approved still waits for the owner. Webhook tokens are 32 random
      bytes, shown once, stored as SHA-256 and compared in constant time. Every refusal is the
      same 404, and the route is rate-limited. It needs no CSRF header because no cookie
      authenticates it. A token can only start that one workflow; deleting the trigger revokes
      it. Retries and resumes reuse the run's input and never skip an approval.
    - _Workflow Studio (M18):_ the agent writes only `workflows/<name>` files with a workflow
      extension, where workflows are on. It never writes through a link, refuses to replace a
      file that changed since the edit began, and writes via a temporary file and a rename.
      Saving is audited (`workflow.save`) and never approves: the new version waits for the
      owner. AI drafts are only text in the editor until the owner saves them, and they are
      audited (`workflow.draft`) and counted toward budgets.
    - _Workflow library (M19):_ exports hold code and trigger settings only, never inputs,
      tokens or results. Imports check the code against its hash, never replace a file, are
      never approved, and their schedules arrive switched off. Webhooks are not imported. A
      pattern inspection of the code is shown with every approval. It raises the risk to high
      (programs, deletions, outside paths) or critical (dynamic or hidden code, embedded
      secrets). It is a help for the reviewer, not a sandbox.
    - _Live updates (M20):_ the stream needs a session and carries only table names and ids of
      the signed-in owner's own work. The server filters by owner, and screens fetch the data
      through the normal, checked API.
    - _Voice (M21):_ in the browser only; the server never receives audio. Dictation is off by
      default, requests on-device recognition, and says plainly when the browser may send audio
      to its own speech service. Replies are spoken only by on-device voices.
    - _Local install (M10):_ `pnpm local:start` binds to 127.0.0.1 only and serves the built app
      from the API server (files only from inside the build folder). Cookies are marked `Secure`
      only when the web origin is HTTPS; on `http://localhost` they stay `HttpOnly` and
      `SameSite=Lax`.
    - _Known limit:_ the token is stored in the agent's config file, readable only by the user
      (`0600` on macOS/Linux; the user's profile folder on Windows). Moving it to the OS keychain
      is planned.

11. **Voice satellite (Phase 5 · M24, TDR 0030).** Paired with the same one-time codes as the
    local agent, but as its own kind of device: a satellite's token works only on
    `/api/v1/voice/connect`, an agent's token only on `/api/v1/agent/connect`, and satellites
    cannot reach files. Speech is recognised on the owner's computer; only text is sent, and the
    voiceprint (voice ID) stays there. Requests are answered by the same pipeline as chat
    (routing, hard budgets before any tokens, audit of every provider call with
    `source: "voice"`); the audit log records `voice.utterance` with device, length and
    language, never the words. One reply at a time per satellite; a closed connection stops it.

12. **Marketing numbers (Phase 5 · M29, TDR 0032).** The Command Center makes the key for the
    product's stats endpoint and keeps it encrypted (`marketing:stats`); the product stores only
    its SHA-256 and compares it in constant time. The answer holds counts only, never names or
    e-mail addresses. Fetches use HTTPS (localhost excepted), no redirects, a 10 s timeout and a
    256 KB limit, and are checked against a schema. The Command Center never posts anything;
    approving, marking posted, deleting, connecting and pausing are audited.

13. **Agents through the Claude subscription (Phase 5 · M31, TDR 0034).** Claude Code is only the
    model: its own tools, MCP servers, settings and saved sessions stay off, and it runs in an
    empty temporary folder without API keys in its environment. Each turn returns proposed tool
    calls as structured output; the server runs them through the same `runTool` checks, worktrees,
    approvals and audit as for every other provider. Runs record $0 (the subscription pays); the
    step limit per run still applies.

14. **Mobile companion (Phase 5 · M28, TDR 0035).** The server still binds to `127.0.0.1`; a phone
    reaches it only through Tailscale Serve (HTTPS, the owner's own devices), so no port is opened
    on the network. The service worker caches only an offline page, never pages or API answers.
    Notifications are shown by the browser from data the open app already has. Since M62 (TDR 0068) the owner may also turn on Web Push per device: each message is encrypted for that
    device (RFC 8291) and signed with the server's VAPID key (RFC 8292), so the push service
    (Google, Apple, Mozilla or Microsoft) passes it on without reading it. Only those services'
    https addresses are accepted, and logs never hold a device's address.
15. **Research on the web (Phase 5 · M27, TDR 0036).** An agent with web tools gets no tool that
    reads or changes the owner's files, notes or repositories (contract and run start). Pages are
    read only from public addresses: http(s) on ports 80/443, no credentials in the address, every
    resolved address public, checked per redirect and again when connecting (DNS rebinding), 2 MB
    and 15 s at most, text types only. Web content reaches the model wrapped as untrusted data that
    a page cannot close. Only search words go to the search service; its API key is stored
    encrypted and saved only after a test search. Every quote in a report is checked by the server
    against the stored page text. Saving a report to a vault uses the agent's `notes.create`, off
    per folder until `acc-agent notes-write <folder> on`: it only creates new Markdown files in a
    `Research` folder, never replaces or deletes one, and resolves the target inside the allowed
    folder. Scheduled research runs within each run's limit and the monthly budgets, and is
    audited as started by the system.
16. **Desktop control (Phase 5 · M26, TDR 0037).** Off per computer until `acc-agent desktop on`
    there. The agent acts only in a signed-in, unlocked session and never bypasses the lock
    screen; input goes through `SendInput` like the owner's own. A desktop agent gets no other
    tools (contract and run start). Each action passes the owner's controls on the server: in
    step mode (the default) it waits for a yes; nothing happens while paused or taken over, and
    after a takeover the agent must look again. Points outside the latest screenshot are refused;
    one run per computer. Only the latest screenshot is kept, in memory, served `no-store`; the
    stored transcript and timeline hold text only. Every control is audited.
17. **Decision Registry (Phase 5 · M32, TDR 0038).** Agents can list decisions and propose new
    ones, always as Proposed; approving, rejecting, editing and superseding are owner-only API
    routes. Approved decisions are never edited in place, every change is kept as an event, and
    all changes are audited (`decision.*`). Decisions reach the model escaped inside a
    `<project_decisions>` block.
18. **Integrations (Phase 5 · M35, TDR 0041).** The owner sets each MCP tool to Off, Ask first
    (the default, also for tools the server calls read-only) or Allowed. An agent with
    integrations gets no other tools (contract, every change, run start). Ask-first calls wait
    for the owner's yes on the run page, with the input shown; no answer in 10 minutes means no.
    Every call is audited with its decision, not its input. Results are wrapped as untrusted
    data. Tokens are stored encrypted, never sent to the browser; https only (http for this
    computer), no credentials in the address, no redirects.
19. **Local MCP servers (Phase 5 · M36, TDR 0042).** MCP servers that run on a computer are set
    up on that computer only (`acc-agent mcp add`); the server and browser can only name one,
    never add, change or start a command. Their environment values stay on the computer; the
    agent reports name, command and arguments. All rules of item 18 apply to their tools. Such a
    server runs with the agent's rights, outside its folder and task limits.
20. **Backups (Phase 6 · M37, TDR 0043).** Backups are encrypted with AES-256-GCM under a key
    derived from the master key (HKDF, a salt per backup); the header is authenticated. Each one
    counts only after a restore into a scratch database gave back every row. Restoring is a
    command on the server, into an empty database only. Downloads go to the signed-in owner
    only, by a fixed file-name pattern (no paths). All backup actions are audited.
21. **System health (Phase 6 · M38, TDR 0044).** The checks only read; they need a sign-in
    because they show the owner's data (`/api/health` stays minimal). Automatic maintenance only
    deletes expired sessions and used or expired pairing codes older than a day, and runs
    `ANALYZE`; each run is audited (`maintenance.run`).
22. **Self-hosting (Phase 6 · M39, TDR 0045).** The image runs as an unprivileged user. In the
    Compose file the database has no published port and the server binds to the host's
    127.0.0.1; outside access only through the HTTPS profile (Caddy). `TRUST_PROXY` is off unless
    set, so X-Forwarded-For is ignored without a proxy. The image never migrates on its own.
23. **API tokens (Phase 6 · M40, TDR 0046).** `acc_pat_` tokens of 256 random bits, stored as
    SHA-256, shown once, read (GET only) or write, with an end date by default (90 days). A
    session cookie wins over a token; only `acc_pat_` bearers are taken (webhooks keep theirs).
    Tokens never reach token management, sign-in, provider keys, backups or pairing codes. All
    other rules (budgets, approvals, limits) apply unchanged. Creating and removing are audited.
24. **Plugins (Phase 6 · M41, TDR 0047).** A plugin file is checked against its SHA-256 and the
    same rules as agents the owner makes (no web with private data, no desktop or integrations
    with other tools). The owner sees what it adds and what to watch, and only the inspected
    hash is installed. Integrations arrive without a token and with every tool at "Ask first";
    workflows arrive unapproved with schedules off, never over an existing file. A plugin made
    by the owner never holds tokens, keys, run history or inputs. Install, remove and export
    are audited.
25. **Rich replies (Phase 7 · M42, TDR 0048).** Replies are split into Markdown tokens and drawn
    by React only: raw HTML shows as text, links only for http(s) and mailto (new tab,
    `noopener noreferrer nofollow`), pictures are never loaded. Choice buttons only send the
    tapped option as the owner's next message, and only on the newest finished reply.
26. **Diagrams and charts (Phase 7 · M43, TDR 0049).** A reply's `diagram` and `chart` blocks are
    checked (size limits, zod for charts) and drawn as SVG by React; names are set as text,
    nothing runs and nothing is fetched. A block that cannot be checked shows as text.
27. **3D (Phase 7 · M44, TDR 0050).** Scene blocks are zod-checked with bounded numbers and drawn
    by the app; labels are set as text. Model files are parsed in the page from their own
    bytes; a glTF that refers to other files is refused and loader requests are blocked. The
    agent's `fs.chunk` follows the same folder and exclusion rules as text reads (32 MB per
    file); the raw route serves attachments with `nosniff`, a sandbox CSP and no caching. Reads
    are audited once with their size.
28. **Results (Phase 7 · M45, TDR 0051).** Saving sends only a reference; the server reads the
    reply, run, research or file itself, for the owner only. The owner's files are never edited
    through results; a download of a file that changed on the computer since it was saved is
    refused. Downloads are attachments with `nosniff`, a sandbox CSP and no caching; images and
    PDF previews are shown from `blob:` addresses. Saves, edits, approvals, deletes and
    downloads are audited.
29. **Web answers (Phase 7 · M46, TDR 0052).** The chat model never reads the web; it may only
    ask for a search. The answering call gets the question and the pages (marked untrusted),
    no notes, decisions or earlier messages, and has no tools. Pages are read with the research
    checks (public addresses only, size and time limits). The query and the sources are shown
    with the answer; `ai.web_answer` is audited without the question.

## Planned controls (designed, not yet built)

| Control                                                                                    | Phase  |
| ------------------------------------------------------------------------------------------ | ------ |
| Passkeys / WebAuthn, MFA                                                                   | 1.x    |
| Budget hard limits enforced before provider calls                                          | 1 · M4 |
| Risk-tiered approvals engine (low/medium/high/critical) — base `approvals` table in 2 · M9 | 3      |
| Path-scoped Local Execution Service, Privilege Broker                                      | 2      |
| Container sandboxes, default-deny egress                                                   | 2–3    |
| Data classification + provider privacy rules                                               | 2      |
| OS keychain / KMS key provider, key rotation                                               | 2      |

## Non-goals for now

Multi-tenancy isolation, customer-managed keys, multi-party approval, EEA residency enforcement
(local-only deployment in Phase 1 keeps data on the user's machine).

12. **Spoken commands (Phase 5 · M25, TDR 0031).** Computer commands (volume, media keys, opening
    an app, locking) are recognised from fixed phrases and carried out by the satellite from a
    fixed list; "open …" only starts apps the owner listed in the satellite's settings, and each
    one is audited (`voice.pc_action`). Starting an agent, making a plan or running a workflow is
    proposed by a model choosing from three tools, but the server checks every name against the
    owner's own projects, agents and approved workflow versions, and nothing runs until the owner
    says "yes" (the proposal expires after 30 seconds). The action then goes through the same
    service as in the app, so its limits, budgets and approvals apply (`voice.command`). High-
    and critical-risk actions, such as merging or Git writes, are never confirmed by voice.
