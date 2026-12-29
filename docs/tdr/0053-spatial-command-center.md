# TDR 0053 — Spatial Command Center

Status: Accepted (2026-12-24)

## Context

The owner asked for a far more dynamic interface, inspired by film AI assistants, and approved
a design in which the Command Center is a quiet, dark 3D world: the orb in the middle, and the
rest of the app one look away instead of on the landing page. Spec §5.2 asks for a clean
landing without a dense dashboard, §5.5 for a minimal animated orb with seven states and
reduced-motion fallbacks. The existing landing page put the orb, the message box, approvals and
recent conversations under each other.

## Decision

**A world made of planes, turned with CSS 3D.** The page has a stage with a CSS perspective of
1000 px. Each place is an HTML plane 1000 px away: the centre straight ahead, Places (sections
and projects) to the left, Activity (runs and approvals) to the right, System (status, spending
and computers) above and Conversations below. Looking at a place turns the whole world by the
inverse of that plane's turn, so the plane in view is drawn at its real size: text stays sharp,
clicks land where they look, and screen readers, focus and links work as on any page. A turn
takes 1.15 s on an ease-in-out curve; with reduced motion it is instant.

**Three ways to look around.** Resting the mouse on an edge of the stage for 0.55 s (a thin
line fills while it waits); the arrow keys when not typing, with Escape or Home to come back;
and a compass of five buttons, which also says in words where the owner is looking. Keyboard
and compass move the focus with the view (to the place's heading, or back to the message box).
Only the place in view can be used: the others are `inert` and faintly visible, as a hint.
Typing never turns the world, and a place's contents load the first time it is looked at (or
about to be), so the landing stays light.

**The world behind it.** A 2D canvas draws a dark sky, calm water with four slow waves that
reflects the horizon and glints with the orb's light, rings in the water while the AI talks or
listens, low mist, dust lit by the orb and a vignette. It uses the same rotation as the CSS
(one shared function, tested), so it turns with the planes. Its only colour is the orb's state
colour. At most 1.5 canvas pixels per screen pixel; with reduced motion it is drawn once per
change.

**The dust orb.** On this page the orb is a tilted ring of 1,600 to 6,000 specks on a 2D canvas,
each state with its own movement (flow, ripples, arcs, wave, comet, burst, tremble) and
satellites with a trail for running agents (amber for approvals). It is drawn still with
reduced motion or when the simple orb is chosen; it never catches clicks. The small orbs in the
header keep the existing WebGL or CSS orb, where a ring of dust would not read.

**When it is shown.** On screens at least 1024 × 560 px, unless the owner chose **Flat** under
**Settings → Appearance** on that device (kept per device, like the orb). Smaller screens and
phones keep the flat page, so nothing on a phone changes. The world is dark in every theme: the
stage redefines the colour tokens to their dark values.

## Alternatives

- **three.js or React Three Fiber for the whole page.** Real 3D, but text in WebGL is blurry or
  needs HTML overlays positioned by hand, and focus, links and screen readers would need extra
  work. CSS 3D gives real perspective with real HTML; three.js stays for 3D content (M44).
- **Panels that slide in flat.** Simpler, but loses the sense of place the owner asked for.
- **Always spatial.** Small screens have no room for planes at an angle; the flat page stays.

## Consequences

- The landing page is a world; everything it showed is still one look (or one key) away.
- The spaces the AI flies the owner into (an explanation, analytics, a project, knowledge, an
  agent) build on the same stage in M48.
- The water costs some drawing time each frame on large screens; the Flat setting and reduced
  motion turn it off or still.
