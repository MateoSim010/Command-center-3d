# AI Command Center

**Your own AI workspace, on your own computer.** Chat, projects, a team of AI agents, voice and
your notes in one place, with a 3D home screen. Use free local models,
Claude, or both. You can follow every step an agent takes, and it asks for your approval where it
counts.

[![CI](https://github.com/MateoSim010/Command-center-3d/actions/workflows/ci.yml/badge.svg)](https://github.com/MateoSim010/Command-center-3d/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The home screen: a ring of golden dust above a message box, with other places at the edges](docs/images/home.webp)

[Quick start](#quick-start) · [Features](#what-it-does) · [Contributing](CONTRIBUTING.md) ·
[Roadmap](docs/roadmap.md) · [Architecture](docs/architecture.md)

## Quick start

You need [Node 24+](https://nodejs.org), pnpm (`npm install -g pnpm`) and
[Docker Desktop](https://docker.com), which runs the database.

```bash
git clone https://github.com/MateoSim010/Command-center-3d.git
cd Command-center-3d
pnpm install
pnpm local:setup
pnpm local:start     # opens http://localhost:3000
```

Create your account, then connect a model in **Settings → AI providers**. The
[full instructions](#run-it-on-your-own-computer-local-dashboard) cover local models, desktop
icons and updates.

## What it does

- Projects, conversations and streamed AI replies, from local models (Ollama), Anthropic models or
  your Claude subscription, with automatic routing, budgets and hard limits.
- Tasks, a team of agents, plans, workflows and background work, with your approval where it counts.
- Your notes and folders with search, web research with checked sources, memory and decisions.
- Voice ("Jarvis"), quick actions and screen tasks on your computer, and a 3D world around the orb.
- Notifications on your computer and phone, with buttons to act, and a daily briefing.
- Encrypted backups, system health, integrations (MCP), plugins, API tokens and self-hosting.
- A searchable audit log, light and dark themes, and English, Dutch and German.

![The Activity Center: a task waiting for approval, and a form to give an agent a new task](docs/images/activity-center.webp)

Phases 1 to 11 are complete. The full requirements are in the
[product spec](docs/MASTER_PRODUCT_SPEC.md).

## Contributing

Help is welcome: code, bug reports, translations, documentation or testing on your own computer.
Start with the [contributing guide](CONTRIBUTING.md). For a security problem, please follow the
[security policy](SECURITY.md) instead of opening an issue.

## Run it on your own computer (local dashboard)

Requirements: [Node 24+](https://nodejs.org), pnpm (`npm install -g pnpm`), and
[Docker Desktop](https://docker.com) (it runs the database). For local AI, also install
[Ollama](https://ollama.com/download) and keep it running.

```bash
git clone https://github.com/MateoSim010/Command-center-3d.git
cd Command-center-3d
pnpm install
pnpm local:setup     # creates .env with a fresh master key, starts the database, builds the app
pnpm local:start     # opens http://localhost:3000 (Ctrl+C to stop)
```

On first start you create your account. Then go to **Settings → AI providers**:

- **Ollama (local models):** press **Connect**; the address is already filled in. Then download a
  model, e.g. `llama3.2:3b` (≈ 2 GB, fast) or `qwen2.5:7b` (≈ 4.7 GB, better answers). Nothing
  downloads until you confirm. Local models are free, and nothing leaves your computer.
- **OmniRoute (optional):** if you run [OmniRoute](https://github.com/cheaper-inference/OmniRoute)
  on this computer (`omniroute --no-open`), press **Connect**. Its combos become models, for
  example free NVIDIA models. A combo only gets short, simple requests unless its name ends in
  `-balanced` or `-frontier`. Requests go to the providers set up in OmniRoute, and their terms
  apply; costs show as $0 here.
- **Anthropic (optional):** add an API key for harder questions. When both are connected, simple
  requests go to the free local model and demanding ones to Claude. Every reply says why, and you
  can pick a model yourself.

**Meaning-based search (optional):** in **Settings → Meaning-based search**, pick a model
(`embeddinggemma`, ≈ 620 MB, understands Dutch and English) and confirm the download. Search and
project chats then also find notes that say the same thing in other words. It runs in Ollama on
your computer; without it, search uses words only.

**Agents:** in the **Activity Center**, give an agent (Researcher, Code reader, Reviewer,
Developer, or one you make yourself) a task in a project and follow every step it takes. Each run
stops at its step, cost and time limits, and you can stop it at any moment. The **Developer**
changes code in its own copy of a linked repository (a Git worktree in the agent's data folder),
can run the checks you allowed there (`acc-agent task add …`), and shows you the diff. Your files
change only when you click **Merge into my branch**. This needs Git changes turned on for that
folder: `acc-agent git-write <name> on`.

**Plans:** for a bigger goal, click **Make a plan**. The orchestrator splits it into steps for your
agents; you can change, reorder, add or remove steps before you click **Approve and start**. Steps
that do not depend on each other run at the same time, and a step after a code change waits until
you have merged that change.

**Review and risk:** every change an agent proposes gets an independent review: a separate AI that
judges the diff without seeing how it was made. Test results come only from checks that really
ran. Each approval shows its risk and why. High risk asks you to confirm that you reviewed it;
critical risk (for example a change to CI) asks you to type the repository name. Rate runs with
👍/👎; each agent's page shows how it has done, and the orchestrator uses that when it chooses
agents.

Back up `.env`: it holds the key that encrypts saved API keys. Next time, `pnpm local:start` is
all you need. With `pnpm local:start` the local agent pairs with `http://localhost:3000`.

### Open it with an icon (Windows)

Run this once, in the project folder:

```bash
pnpm local:shortcut
```

Your desktop then has two icons. **Command Center** starts Docker Desktop if needed, the database,
the app and (once paired) the local agent, and opens the app in its own window. A small window
shows the progress and closes by itself; nothing else stays open. **Stop Command Center** stops
everything except Docker Desktop, which other programs may use. Nothing starts with Windows by
itself. If something fails, the window stays open and says why; the logs are in `.acc/logs` in
your home folder.

After an update (`git pull`), stop the Command Center and run `pnpm install` and
`pnpm local:setup` once. Run `pnpm local:shortcut` again only if you move the project folder or
Node. Without icons, `pnpm local:open` and `pnpm local:stop` do the same.

## On a server (self-hosting)

To keep it always on, on a home server or a VPS, run it with Docker Compose. HTTPS is optional
and comes through Caddy. See [infra/selfhost](infra/selfhost/README.md).

## On your phone

On a phone the Command Center has a tab bar (home, chats, activity, projects) and a menu with
every section. What waits for your approval shows as a badge, so you can approve on the go.

The server only listens on your own computer (`127.0.0.1`). To reach it from your phone, use
[Tailscale](https://tailscale.com) (free for personal use): it gives your devices a private
network and an HTTPS address, and nothing is opened to the internet.

1. Install Tailscale on the computer and on the phone, and sign in to the same account on both.
2. On the computer, with the Command Center running:
   `tailscale serve --bg 3000`
   It prints an address such as `https://my-pc.tail1234.ts.net`.
3. Open that address on your phone and sign in.
4. Install it as an app: on an iPhone, open the share menu in Safari and choose **Add to Home
   Screen**; on Android, choose **Install app** in Chrome's menu.
5. Optional: in **Settings → Notifications when the app is closed**, choose **Turn on**. You then
   get the alerts you chose (such as a plan waiting for your approval, or a failed task), also
   while the app is closed. They come through the push service of your phone's browser (Google or
   Apple), encrypted for your phone only: that service passes them on but cannot read them. Your
   computer must be on, with the Command Center running. Use **Send a test** to check it.
   A plan that waits for you has **Approve** and **Decline** buttons on its notification, and a
   failed task has **Try again**. On an iPhone, tap the notification and use the same buttons on
   the **Notifications** page.

Stop sharing with `tailscale serve --https=443 off`.

## Research on the web

**Research** answers a question from the web. The web researcher searches, reads the pages and
hands in a report. The Command Center checks every quote against the page it comes from and
shows which ones it found. It also lists where sources disagree, rates the sources, and lets you
download the report as a Markdown note (for Obsidian) or as a full record.

Choose a search service on the Research page first:

- **SearXNG** (free, your own): run it with Docker, for example
  `docker run -d -p 127.0.0.1:8888:8080 searxng/searxng`, turn on the `json` format under
  `search.formats` in its `settings.yml`, and enter `http://127.0.0.1:8888`.
- **Brave Search API** or **Tavily**: create a key on their website and paste it. It is stored
  encrypted.

Only the search words leave your computer. The web researcher cannot read your files or notes,
and it reads only public web pages.

**Save to your vault.** To save a report as a note in an Obsidian vault (or folder) linked to the
project, allow it once on that computer and restart the agent:

```sh
pnpm agent notes-write <folder name> on
```

The agent then only creates new notes in a `Research` folder; it never changes or deletes one.

**Repeat automatically.** On a report, choose **Every day** or **Every week**. Each run is a new
research within the same spending limit, and the page shows which sources are new or changed
since the last run.

## Let an agent use your computer (desktop control)

For apps without an integration, the **Desktop operator** can look at your screen and click,
type and press keys, while you watch. It is the last resort, and it is off until you allow it on
that computer (Windows) and restart the agent:

```sh
pnpm agent desktop on
```

Start it under **Activity Center → New task**: choose **Desktop operator**, the computer and the
task. By default it asks before each step: the run page and **Live** show the screen, where it
will click and what it wants to do, with **Allow** and **Skip**. You can **Pause**, **Take over**
(use the computer yourself, then **Give back**) or **Stop** at any moment. It works only while
you are signed in and the computer is not locked. Only the latest screenshot is kept, in memory;
nothing of your screen is stored. It needs a Claude model with an API key.

## Keep track of decisions

Each project has a **Decisions** card: what is still to decide, what is approved and earlier
decisions. Record a decision with why and the options you did not choose, or tick **Already
decided**. Agents can propose decisions too; they show up under **What needs you** until you
approve or reject them. An approved decision cannot be edited: choose **Supersede** to replace
it, so the old one stays visible. Chats and agents in the project follow the approved decisions.

## Arrange a project

A project page is made of panels: overview, conversations, agent activity, research, linked
folders, decisions and AI & budget. Panels with something waiting for you or running move up,
with a label that says why; nothing moves while you are working in the page. Choose **Arrange**
to pin, move, widen or hide panels, or to turn moving off. **Save as layout** keeps the
arrangement under a name; pick it under **Layout** in any project, or go back to **Default**.

## The orb

The orb shows what the AI is doing: listening, thinking, reading aloud, agents working (one dot
around it per running agent, amber for approvals waiting for you), just finished or just failed.
When something waits for you (an approval or a plan to approve), the orb turns warm yellow and
sends out slow rings until you deal with it.
In **Settings → Appearance** choose **Simple** on a device to save power; with "reduce motion"
on in your system it always stays simple and still.

## Look around the Command Center

On a laptop or desktop the Command Center is a quiet, dark world with the orb in the middle and
water below. Each direction holds a place: **Places** to the left (sections and projects),
**Activity** to the right (what runs and what waits for you), **System** above (status,
spending, computers) and **Conversations** below. Rest the mouse on an edge of the screen, use
the arrow keys (when you are not typing) or the compass at the bottom left; Escape comes back to
the middle. Prefer the old page? Choose **Flat** under **Settings → Appearance** on that device.
Phones and small windows always show the flat page.

Ask something in the middle and the answer appears right there, under the orb. When the answer
is better shown than told, the AI takes you into a **space** behind the orb: an explanation in
windows (each part in its own window, around a 3D model or picture when there is one), your spending this month, a project, your notes, your agents or a task. Try _"show me what
I spent this month"_, _"explain how a car works"_ or _"show me the launch task"_.
In **Activity** to the right, press an open task or an agent at work to open it as a space; the
space has a link to its full page. **All tasks** shows your tasks there too. **Back** or Escape brings you
back; **Show me** under the answer takes you there again, and **Open as conversation** opens
the whole chat.

## Give your assistant a personality

Under **Settings → Assistant** you name your assistant (Jarvis unless you change it) and pick
how it talks: **Butler** (calm and polite, with a dry sense of humour now and then),
**Friendly** or **Plain**. Add your own wishes in a few words, such as _"call me Mateo"_. It
sounds the same in chat and by voice. It changes the tone only: approvals and budgets stay as
they are.

## Connect other apps (integrations)

Under **Integrations**, connect an app's MCP server: its address (https) and, if needed, a
token. Each tool it offers starts at **Ask first**; set it to **Allowed** or **Off**. Then give
the integration to an agent (**Activity Center → agent → Integrations**). When the agent wants
to use an Ask-first tool, the run page shows what it wants to send, with **Allow** and **Don't
allow**. The page also lists which apps from the plan work today and which are not built yet.

MCP servers that run as a program on your computer are set up on that computer, through the
agent. Only you can do that there; the Command Center can only use what you set up:

```bash
pnpm agent mcp add files -- npx -y @modelcontextprotocol/server-filesystem C:/Docs
pnpm agent mcp add notion --env NOTION_TOKEN=... -- npx -y @notionhq/notion-mcp-server
pnpm agent mcp            # list them;  pnpm agent mcp remove files
```

Restart the agent, then choose **On a paired computer** under **Integrations**. Keys given with
`--env` stay on that computer. Such a server runs with your rights on that computer, outside the
agent's folder limits: add only servers you trust.

## Backups

Settings → **Backups** makes an encrypted backup of the whole database every day (or every week,
or only when you click **Back up now**). Each backup is checked by restoring it into a scratch
database; only then does it say **Restore checked**. Files go to `.acc/backups` in your home
folder, or to `BACKUP_DIR`. Download one now and then to another disk.

Backups are encrypted with your `MASTER_KEY`. Keep a copy of that key somewhere safe: without it
no backup can be read. To restore, stop the Command Center, create a new empty database, point
`DATABASE_URL` at it, and run:

```bash
pnpm backup restore C:/path/acc-backup-20261223-030000.accbak
```

`pnpm backup create` and `pnpm backup verify <file>` work from the command line too.

## System health

Settings → **System health** checks the database, disk, backups, paired computers, AI providers,
failed work and costs, and says what needs you, with a link to fix it. Once a day the Command
Center also does small maintenance on its own: it removes expired sign-ins and old pairing codes
and refreshes the database statistics. Nothing you could still use is removed.

## Your own scripts (API tokens)

Settings → **API tokens** makes a token for your own scripts and tools. It is "Only read" unless
you choose otherwise, and it stops after 90 days. Use it with the typed client in
[packages/sdk](packages/sdk/README.md), or send it as `Authorization: Bearer acc_pat_…` with the
header `x-acc-request: 1`. A token can never manage tokens, see AI keys or reach backups.

## Rich replies

Answers in the chat show tables, lists and code with colours and a Copy button. When there are a
few clear options, the assistant shows them as buttons: tap one to answer. Links open in a new
tab; pictures in a reply are never loaded on their own.

When a picture explains better, the assistant draws one: a flow diagram for steps, or a bar or
line chart for numbers. Hover or use the arrow keys to read values, or choose "Show as table".

For shapes and positions it can show a **3D view**: drag to turn, scroll or pinch to zoom,
"Reset view" to start over. In Settings → Devices → Browse, `.glb`, `.gltf`, `.stl` and `.obj`
files open in the same 3D viewer (update and restart the agent first:
`pnpm agent start` after `git pull` and `pnpm install`).

## Results

Under a reply, an agent run, a research report or a file in the device browser, **Save as
result** keeps it. The **Results** page (and a panel on each project) lists them by project and
kind. Open one to see it in the form that suits it (text, code, table, chart, diagram, 3D,
picture or PDF), edit what the AI made into a new version, compare two versions, approve one and
download it. Your own files are shown read-only, as they are on your computer.

## Answers from the web

Once a search service is chosen on the **Research** page, the assistant looks things up on the
web when a question needs current information (news, weather, prices, opening hours), or when
you tick **Search the web** under the message box. The answer lists what was searched and its
sources. The part that reads the web never sees your notes, decisions or earlier messages.

## Plugins

Settings → **Plugins** installs a plugin file: a set of agents, integration addresses and
workflows that someone shared. You first see what it adds and what to watch, and nothing gets
more power than what you make yourself: integrations start without a token and with every tool
at "Ask first", workflows still need your approval and their schedules start off. **Make a
plugin** puts your own agents, integrations and workflows in one file to share; tokens and keys
are never in it.

## Talk to it (voice satellite)

Say **"Jarvis"** and your question, and hear the answer in the language you asked in (Dutch,
English or Croatian). Speech is recognised on your computer; only the text is sent. Needs
[uv](https://docs.astral.sh/uv/) and a microphone. In **Settings → Devices → Pair a computer**:

```bash
pnpm voice pair http://localhost:3000 ABCD-EFGH   # the code shown there
pnpm voice learn-voice                            # optional: answer only your voice
pnpm voice start
```

**Daily briefing.** In **Settings → Daily briefing**, choose a time. Every day at that time you
get a notification with what happened since yesterday (tasks done, failed, waiting for you), and
Jarvis says it out loud if the voice window runs. If your computer was off at that time, it comes
when the Command Center starts later that day.

**Quiet hours.** In **Settings → Quiet hours**, choose from when until when it stays quiet. Only
urgent notifications reach your devices then; the rest waits in your inbox and comes as one
notification afterwards. During the day too, notifications that come right after each other arrive
as one.

Questions and answers are kept in a "Voice" conversation in your inbox, with the usual routing,
budgets and audit log. It can also do things (TDR 0031):

- "Jarvis, what needs me?" or "how is project Website going?": counted from the project overview.
- "Jarvis, start the Researcher on project Website: compare hosting options", "make a plan for
  …", "run the backup workflow": Jarvis asks "Shall I …?" and acts on a spoken yes.
- "Jarvis, what's the weather tomorrow?" or "zoek op internet …": with a search service (set on
  the Research page) it answers from the web, briefly; the sources are in the Voice conversation.
- "Jarvis, volume 30", "louder", "next song", "open calculator", "lock the screen": done by the
  satellite itself, from a fixed list (apps only from your own list).

**Talk over it.** While it speaks, say **"Jarvis"** or **"stop"** to cut it short; "Jarvis,
…" with a new question is answered right away. Only your voice counts (with `learn-voice`) and
only when you speak louder than its own voice from the speakers; with a headset it hears you
best. After an answer you can ask a follow-up without "Jarvis" for a few seconds. In English it
speaks with a calm British voice; choose another one with `pnpm voice set-voice en <voice>`
([Piper voices](https://huggingface.co/rhasspy/piper-voices)). If it interrupts itself, raise the
level: `pnpm voice interrupt on --level 0.04`, or turn it off with `pnpm voice interrupt off`.
In the browser, dictating or sending a new message stops a reply that is being read aloud.

Details: [apps/voice](apps/voice/README.md).

## Development

Requirements: Node 24+, pnpm 12+, Docker.

```bash
pnpm install
cp .env.example .env          # local development settings; never commit .env
# set MASTER_KEY in .env:  openssl rand -base64 32   (encrypts stored API keys; back it up)
pnpm db:up                    # Postgres 16 + pgvector on 127.0.0.1:5433
pnpm db:migrate
pnpm dev                      # API on :3001, web on http://localhost:5173
```

Open http://localhost:5173. On first run you create the owner account; after that you sign in.
To get AI replies, open **Settings → AI providers** and connect an Anthropic API key (create one in
the Claude Console). Each reply sends the conversation to Anthropic; this is recorded in the audit log.

## Do things on your computer (quick actions)

Ask in a chat or by voice: "open Spotify", "open my Downloads", "go to nos.nl", "switch to
Outlook", "volume to 30%", "next song". The local agent on your computer does it at once, and the
reply shows **Done on <your computer>**. It can only open installed apps, folders,
websites and windows, and set the volume and music. It never deletes, sends, buys or types
anything this way. A reply that used web pages or your notes waits for **Run** first, and so does
an older reply when you open it again. Everything is in **Settings → Audit log**.

They work on Windows and macOS. On a Mac, "switch to" finds a running app by its name, and the
music keys do not work yet.

Quick actions are on by default once the agent runs. Turn them off on that computer with
`pnpm agent pc off`, and restart the agent.

## Screen tasks from a chat

Ask for something that needs clicking in apps, for example "put this week's figures in the
report and send it". The reply shows a **Screen task**. Check the task and the computer, and
press **Start**: that is your one approval. The screen agent then works on its own while you
watch, right in the chat. It still asks you first (**Allow** or **Skip**) before it sends, buys,
deletes or signs in. You can **Pause**, **Take over** or **Stop** at any time, or switch on
**Ask me before each step**. **Save as screen agent** keeps the task as an agent of your own, under
**Agents**. It needs desktop control on that computer (see above) and a Claude model with an API
key.

## Change the Command Center itself

Ask in a chat, for example "make the orb a bit bigger" or "add a Dutch text to the voice
page". The reply shows a **Change to the Command Center** card. Press **Make this change**. The
Developer agent then makes the change in its own copy of the code and runs your check there.
With your Claude subscription connected, it works through Claude Code. A small change with a
green check is merged by itself: at most 6 files and 150 lines, nothing deleted, and nothing in
the database, packages, CI, sign-in, secrets, devices or the agent. Anything else waits for your
**Approve** on the run page, and the card says why. Restart the Command Center to use a merged
change. It is not pushed to GitHub by itself.

Set it up once, on the computer with the code:

```bash
pnpm agent allow cc "C:\path\to\Command-center-3d"
pnpm agent git-write cc on
pnpm agent task add check --folder cc --timeout 1800 -- pnpm run check:self
```

Link the folder to a project as a **Git repository**, restart the agent, and choose the
repository and the check under **Settings → Change the Command Center itself**.

## Tasks

Everything you ask the agents to do is a **task**: a plan or a single run. The **Activity Center**
lists them, open and most urgent first. A task's page shows where it stands (pending, planning,
assigned, running, being checked, waiting for you, completed, failed or cancelled), what it cost
so far, its result and its history step by step. Change its **priority** there, or cancel it. A
plan whose steps only read (analysing, researching, summarising) starts by itself, without
asking. Plans that change files or use the screen or other apps still wait for your approval.
Turn this off under **Settings → Assistant** (_Start plans that only read by themselves_).
Scripts can create tasks too: `POST /api/v1/tasks` with a description, the project and
optionally an agent and priority.

## The agent team

Besides the Researcher, Code reader, Reviewer, Developer, Web researcher and Desktop operator,
there are three more built-in agents. The orchestrator (**Make a plan**) chooses among all of
them.

- **Marketing** reads your notes and the content calendar and puts new posts in the calendar
  as **drafts**. Nothing goes out: you approve and post. It may read the product numbers only
  when you turn on **Let agents read these numbers** on the Marketing page.
- **Data analyst** analyses CSV and TSV files in your project folders. The numbers are counted
  exactly by the Command Center, not guessed by the model.
- **Personal assistant** looks at your tasks and at what needs you in every project, and tells
  you what matters first.

On an agent's page, **Pause** stops it from starting new work: plan steps for it wait until you
**Resume** it. On a running plan, **Give to** moves a step that has not started to another
agent. A failed or cancelled task has **Start again**, optionally with another agent.

## Background work

Tasks keep working in the background.

- **New task** on the Activity page gives work to one agent or lets the orchestrator make a plan.
  Each task has a **budget** and a **time limit**. If it goes over one of them, it stops and the
  task says why.
- At most three runs work at once. When all three are busy, a new task waits its turn, and the
  most urgent task starts first.
- If the model is busy or the server restarts, a task tries again by itself after a short wait.
  It tries at most three times. Its page shows each try.
- Fill in **Repeat** with a cron line, for example `0 7 * * 1-5` (weekdays at 7:00), and the
  task comes back on that schedule. **Schedules** on the Activity page lists them. There you
  can turn one off or delete it.

## Memory

The assistant and the agents remember what you want them to.

- On the **Memory** page you add a fact ("The launch is on 1 March") or a preference ("Texts in
  Dutch at B1 level"). Each one is for everywhere or for one project.
- In a chat, **Remember this** under a message keeps that message.
- The Personal assistant may **propose** a lesson. It is only used after you click **Keep**.
- A reply or a task only gets the memories that fit it, plus the ones you pinned (**Always send
  along**). The search runs in your own database, and nothing is sent to another service for it.
- Change, pin or delete any memory, or use **Forget everything**. Turn memory off under
  **Settings → Assistant**.

## Notifications

**Notifications** in the menu is your inbox. It shows:

- plans and changes waiting for your approval;
- tasks that failed or are done;
- schedules that could not start;
- proposals by agents.

The menu shows how many are unread. Mark notifications read or unread, mark all as read, or
delete them. Something you deal with elsewhere (you approve the plan) is marked read by itself.

Under **Settings → What you are notified about**, choose for each kind: off, inbox only, or inbox
and devices. "Devices" means a notification on a computer or phone where you allowed them
(**Settings → Notifications and app**), while the app is open or installed. Nothing goes through
a push service. Push while the app is fully closed is not built (see TDR 0064).

## Briefing and agent monitor

Ask the assistant "what have you been working on?" (or "wat heb je gedaan?", or in Croatian "što si radio?"), in chat or by
voice. It answers from what your tasks and agents really did: what finished, failed and waits for
you, and what it cost. It does not make up work.

When you come back, the home page shows **While you were away**: tasks that finished or failed,
what waits for you, and the cost of the agent runs. In the 3D world, press **While you were
away** in the middle. **Got it** hides it until there is new work.

**Activity → Live** has the **Agent monitor**: each agent at work with its steps and cost against
its limits and its last step, what waits in its queue, and its last 24 hours.

## Local agent (your files)

To let the Command Center read folders on your computer (for example your Obsidian vault), run
the local agent there. It connects out to the Command Center and can only reach folders you allow
in its own config file; secrets such as `.env` files and keys are never read. Link a vault folder to a project (project page → **Linked folders**), press **Sync**, and search your notes under **Knowledge**, in English or Dutch. In that project's chats, replies use the most relevant note sections and list them under **Sources**; switch this off per message with **Use project notes**. Open
**Settings → Devices → Pair a computer** for the exact commands. In short:

```bash
pnpm agent allow Vault "C:\Users\you\Documents\Vault"   # allow a folder (read-only)
pnpm agent pair http://localhost:5173 ABCD-EFGH           # code from Settings → Devices
pnpm agent start                                          # keep it running
```

**Git repositories.** Allow the repository's top folder and link it to a project as a **Git
repository**. Its page shows the changes, diffs and history. Commits, branches, pull and push are
off until you allow them on that computer. Even then, each one waits for **Approve and run** in the
app:

```bash
pnpm agent allow shop "C:\Users\you\code\shop"
pnpm agent git-write shop on                              # allow Git changes (each still approved)
pnpm agent task add test --folder shop -- node --test     # a command the app may ask to run
```

**Workflows.** Put TypeScript, JavaScript or Python scripts in a `workflows/` folder of a linked
repository and allow them on that computer with `pnpm agent workflows shop on`. They show under
**Workflows** and run there without AI. Each new version of a file waits for your approval once.
A script reads its JSON input from `ACC_WORKFLOW_INPUT` and returns a result by printing
`::result::` followed by JSON. On a workflow's page, **Triggers** start it on a schedule (cron)
or from a webhook (`POST /api/v1/hooks/workflows/<id>` with the token shown once), and failed runs
can be retried automatically. The **Studio** on the same page edits the code, compares it with
the version you approved, and drafts code with AI. Writing with AI has a cost; running costs no AI.
**Export** a workflow to a `.json` file and **import** it in another repository. Its code is
inspected, schedules arrive switched off, and it runs only after you approve it there.

## Commands

| Command               | What it does                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm local:setup`    | One-time local install: .env with a master key, database, build                                             |
| `pnpm local:start`    | Run the local dashboard at http://localhost:3000                                                            |
| `pnpm local:open`     | The same in the background, with Docker and the local agent, in its own window                              |
| `pnpm local:stop`     | Stop what `local:open` started, and the database                                                            |
| `pnpm local:shortcut` | Windows: put icons for these two on the desktop                                                             |
| `pnpm dev`            | Run server and web app with reload                                                                          |
| `pnpm check`          | Format check, lint, typecheck, unit + integration tests                                                     |
| `pnpm test:e2e`       | Playwright end-to-end tests (needs the database up)                                                         |
| `pnpm build`          | Production build of the web app                                                                             |
| `pnpm db:up`          | Start the development database                                                                              |
| `pnpm db:down`        | Stop it (data is kept in a Docker volume)                                                                   |
| `pnpm db:migrate`     | Apply pending migrations                                                                                    |
| `pnpm db:generate`    | Generate a migration from schema changes                                                                    |
| `pnpm agent …`        | Local agent: `pair`, `allow`, `revoke`, `folders`, `git-write`, `workflows`, `pc`, `task`, `tasks`, `start` |
| `pnpm backup …`       | Backups: `create`, `verify <file>`, `restore <file>` (into a new, empty database)                           |

## Documentation

- [Architecture](docs/architecture.md) · [Component map](docs/component-map.md) ·
  [Data model](docs/data-model.md) · [Security model](docs/security-model.md)
- [Development standards](docs/development.md) · [Roadmap](docs/roadmap.md) ·
  [Technical Decision Records](docs/tdr/README.md) · [Repository audit](docs/repository-audit.md)

## License

[MIT](LICENSE)
