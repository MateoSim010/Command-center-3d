# TDR 0057 — Quick actions on the computer

Status: Accepted (2026-12-24)

## Context

The owner wants to ask the assistant to do things on their computer: open an app, a folder, a
website or a window, and change the volume or the music. They chose that these safe actions
need no question (Phase 9). Spending, sending and deleting keep asking. The local agent (TDR 0011) already connects out to the server, and the voice satellite (TDR 0031) already handled a
few spoken commands on its own computer, but only for apps the owner listed. A chat could not
do any of this.

## Decision

**A fixed list of actions, run by the local agent.** `open_app`, `open_folder`,
`open_website`, `focus_window`, `volume_set`, `volume_up`, `volume_down`, `mute`, `play_pause`,
`next_track` and `previous_track`. Nothing else: no typing, no files, no commands. The agent
method `pc.act` checks each request against the same schema as the server.

- **Apps** come from the Start menu (`Get-StartApps`, cached 5 minutes), matched by name: exact,
  then starts-with, then a whole word, with a few Dutch and English aliases (Kladblok ↔ Notepad).
  They open by their Start-menu id through Explorer (`shell:AppsFolder\…`), never through a shell.
- **Folders**: Downloads, Documents, Desktop, Pictures, Music, Videos and Home (in English or
  Dutch, as Explorer shell folders, so redirected folders work), an allowed folder by name, or an
  existing full path. Opening a folder in Explorer reads or changes nothing.
- **Websites**: http(s) only. A bare domain gets `https://`. No other schemes, and no passwords in
  the address.
- **Windows**: the first window whose title contains the name, brought to the front. The name
  reaches PowerShell only as an environment variable.
- **Volume and media** are key presses (`keybd_event`). Windows has no "set volume" key, so
  `volume_set` goes down to zero first, then up in 2% steps.

On by default; `pnpm agent pc off` turns them off on that computer. The agent reports `pc` in its
hello, and the device card shows "quick actions on". Systems other than Windows and macOS answer
`unsupported`.

**On macOS** (added 2026-12-29) a second driver does the same with two programs of the system,
`open` and `osascript`, called by their full path and without a shell:

- **Apps** are the bundles in the Applications folders, opened by their place on disk.
- **Folders**: a program is a folder too on a Mac, and opening it would start it. Such folders,
  and links to them, are refused; apps open by name only.
- **Windows**: a running app whose name contains the words, not a window title. Reading titles
  needs the Accessibility permission; finding an app does not.
- **Volume** is set directly. The **music keys** also need that permission, so they answer
  `unsupported` for now.
- The scripts are fixed. A name or number reaches them only as an argument.

**From a reply.** The chat and voice instructions describe a ```computer block (one action or up
to five). `POST /api/v1/pc/act` picks the most recently seen computer that has quick actions on.
It answers `no_computer` or `pc_off` with the command that fixes it, and audits each action as
`pc.act` or `pc.failed`, with the device, action, target, source and result.

- **In a chat**, a reply that was just written in this tab runs its block at once and shows
  "Done on <computer>" per action. It stops at the first failure and shows why. An older reply,
  or a block opened again later, waits for **Run**, so reloading a page never repeats an action.
- **By voice**, the server runs the block after the reply. The satellite does not read code
  blocks aloud.
- **A reply that used web pages or notes** never runs by itself: those may contain instructions
  someone else wrote. Its block waits for **Run**.
- A spoken "start …" that is not an agent, plan or workflow now gets a normal answer instead of
  "I do not know what to start", so "start Spotify" works.

## Alternatives

- **Let the AI call a tool during the reply.** That fits a model that supports tools, but not
  every provider does, and the block also works with local models. A block also shows the
  owner exactly what happened.
- **Run the chat's blocks on the server too.** One path for both, but the result would have to
  be stored with the message. A reload would also need care not to run a block again. The
  browser already shows the result.
- **Ask first.** Safer, but the owner chose not to be asked for these.

## Consequences

- "Open Spotify and put on some music" works from a chat and by voice.
- A wrongly heard name opens nothing and says so ("No app called …").
- Everything stays on the fixed list. Screen control by an agent stays its own feature (M26,
  and M52 next).
