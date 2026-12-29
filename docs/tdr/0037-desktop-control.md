# TDR 0037 — Desktop control as the last resort

Status: Accepted (2026-12-23)

## Context

Phase 5 · M26 (spec §17 "Live Agent View & application control", §16 "Integration methods",
§10.6 "Windows session management", TDR 0028 point 4). Some work only happens in apps that have
no API, MCP server, command-line tool or file format the Command Center can use. The spec ranks
GUI automation last, wants it visible in the Live Agent View with pause, resume, stop and user
takeover, forbids bypassing the lock screen, and forbids continuous screen recording by default.

## Decision

**A built-in Desktop operator with five tools.** `desktop_screenshot`, `desktop_click`,
`desktop_type`, `desktop_key` (an allow-list of keys with ctrl, alt, shift, win) and
`desktop_scroll`. An agent with any of them gets no other tool (contract and run start): the
screen can show anything the owner has open, so it stays out of reach of file, note, repository
and web tools. The system prompt says it is the last resort, that the screen is content and not
instructions, and never to type secrets, sign in, pay, send or delete unless the task asks.

**The local agent does the work, only when allowed on that computer.** New agent methods
`desktop.status`, `desktop.screenshot` and `desktop.act`. They refuse unless the owner ran
`acc-agent desktop on` there (`desktop_off`). Before each call the agent checks that it runs in a
signed-in session (not session 0) and that the input desktop is not locked (`OpenInputDesktop` +
`SwitchDesktop`); otherwise it answers `session_locked` and does nothing. Mouse and keyboard go
through `SendInput`, as if the owner used them, so what a user cannot do (Ctrl+Alt+Del, the lock
screen) the agent cannot either. Screenshots: the primary screen through GDI (`StretchBlt` into
a box of at most 1280×800), encoded as JPEG. The calls are made from Node through koffi (FFI)
and jpeg-js; the agent is DPI-aware, so screenshot, pointer and clicks share physical pixels.
Only Windows has a driver for now; other platforms report "Windows only".

**The server keeps a session per run, in memory.** It converts the model's screenshot pixels to
screen pixels, refuses points outside the latest screenshot, and keeps only the latest screenshot
(served with `no-store`). Before every action it applies the owner's controls:

- **step mode** (default): each click, typing, key or scroll waits until the owner allows or
  skips it in the Live Agent View, which shows where it will land. Looking needs no yes.
- **watch mode**: actions run on their own; the owner can switch back at any time.
- **pause / resume**, **take over / give back**: nothing happens while paused or taken over.
  After a takeover the next step is not carried out; the agent gets a fresh screenshot and is
  told the owner used the computer.
- **stop**: the normal run stop; a waiting step ends at once.

One run per computer at a time. Desktop runs may take 60 minutes (they wait for the owner);
the step and spending limits and monthly budgets apply as for every run.

**Pictures reach the model, never the database.** Tool results can carry an image
(`AgentToolResult.image`), sent only to drivers with `vision` (Anthropic). Older screenshots are
replaced by a note once there are more than six, keeping the newest three, so prompt caching
holds for most turns. The stored transcript and the run's timeline keep text only. A desktop
agent on a model without vision is refused at start with a clear message.

**Live.** Session changes go out as `pg_notify('acc_live', …)` with topic `desktop`, so the
Live Agent View and the run page refresh at once (TDR 0025). Every control is audited
(`desktop.control`); the run start records the computer and the mode.

## Alternatives considered

- **PowerShell with inline C# for input and capture:** blocked by Windows Defender (AMSI) as
  malicious content. Working around the antivirus is not acceptable; calling the same Windows
  APIs from the agent's own process is not flagged.
- **A native module (robotjs, nut.js):** needs a compiler or large prebuilt binaries per Node
  version. koffi ships prebuilt binaries for every platform and needs no build step.
- **Anthropic's built-in computer-use tool:** tied to beta headers and model versions, and the
  same custom tools work with the mock and any future vision driver.
- **A streamed screen:** continuous recording, which the spec rules out by default; a screenshot
  per step is enough to follow and steer the agent.
- **Run it in a virtual machine:** stronger isolation, but the task is to operate the owner's own
  apps; a separate desktop can come later for untrusted tasks.

## Consequences

- An app without an integration can be operated, step by step, with the owner watching.
- Nothing about the screen is stored; after the run only the text of the steps remains.
- Each step costs a model turn with an image (about 1,000–1,500 input tokens per screenshot).
- Only the primary monitor, only Windows. The fake driver (`ACC_AGENT_DESKTOP_DRIVER=fake`) is
  for tests only.
