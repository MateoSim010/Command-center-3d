# TDR 0040 — AI orb identity

Status: Accepted (2026-12-23)

## Context

Spec §5.5 asks for a minimal animated 3D orb as the primary AI identity, with subtle states
(idle, listening, thinking, speaking, executing, completed, error), abstract visuals for complex
agent activity instead of cartoon avatars, and performance and reduced-motion fallbacks.

Since Phase 1 the Command Center had a CSS orb: a gradient circle that breathes. Only "thinking"
and "error" looked different, and the orb did not know what the AI was doing: the large orb on
the Command Center only turned to thinking while a message was sent.

## Decision

**A 3D orb drawn by a small WebGL shader.** One lit sphere with a slowly flowing surface (layered
noise), a highlight, a rim and a soft glow. Each state has its own colours, flow speed and, for
listening and speaking, a gentle beat. State changes blend over about a second. No 3D library:
the shader and its setup are about 250 lines, so the app stays small.

**The orb follows what the AI is doing.** One state for the whole app, from what is really
happening, most immediate first:

1. listening: dictation is on;
2. speaking: a reply is being read aloud;
3. thinking: a chat reply is being written;
4. error: a run failed in the last 6 seconds;
5. executing: an agent run is in progress;
6. completed: a run succeeded in the last 6 seconds;
7. idle.

Parts of the page report listening, speaking and thinking while they do it; runs come from the
server, refreshed by live updates. Nothing is sent anywhere for this. The small orb in the
header and the large orb on the Command Center show the same state.

**Work around the orb, not faces.** Around the large orb, each running agent is a small dot on a
slow orbit and each approval waiting for the owner is a slightly larger amber dot (at most
eight). The orb is decorative and hidden from screen readers; a short text says the same in
words (for example "Agents are working. · 2 running · 1 waiting for you").

**Fallbacks.** The simple CSS orb is used when:

- the system asks for reduced motion (it then stands still);
- the owner chooses **Simple** in Settings, which is kept per device because devices differ;
- the orb is smaller than 48 px, where 3D detail would not show (the header);
- the browser has no WebGL, or the WebGL context is lost.

The CSS orb now has all seven states too, with the same colours. The 3D orb draws at most
30 frames a second, and stops while the tab is hidden or the orb is off screen.

## Alternatives considered

- **three.js:** convenient, but about 150 kB compressed for one sphere.
- **A video or animated image per state:** no blending between states, larger downloads and
  fixed colours that ignore the theme.
- **An avatar per agent:** the spec rules this out; dots on an orbit show how much is going
  on without pretending agents are people.
- **The voice satellite's listening and speaking:** the satellite runs on another computer and
  has its own signals; the orb shows what happens in this browser and the server's runs.

## Consequences

- The Command Center page keeps one WebGL context; small orbs never create one.
- Stopped and interrupted runs leave no afterglow: only success and failure are worth a moment.
- The state shown is a summary: several things can happen at once, and the most immediate wins.
