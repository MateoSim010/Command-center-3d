# TDR 0071 — Explanations in windows, and the ring as the mark

Status: Accepted (2026-12-26)

## Context

In the world (TDR 0053), a reply only opened a space when the model wrote a space block (TDR
0054). A reply that explained how a car works, with a 3D model, headings and choices, had none:
it stayed in the small message list under the orb. And an explanation that did open showed one
step at a time in one large panel. The owner asked for explanations in separate windows in the
3D world. The app's icon was still the purple ball from before the dust orb.

## Decision

**It opens by itself.** In the world, a reply that has just been written opens as an explanation
when it has a readable picture (3D scene, diagram or chart) with text, or three or more headed
parts. A space block still wins. A reply with something to start or approve (a computer, screen
or change block) stays in the conversation, where its buttons are. The reply keeps **Show me**.

**Windows instead of steps.** Each heading, or line of only bold text, starts a window; text
before the first is "In short". Pictures leave the text and stand in the middle, larger, with a
button for each when there are more. Windows stand left and right of it, turned a little towards
the owner; without a picture they fill up to three columns. All stay in view. The chosen one is
brighter, keeps the most room in a full column and brings its own picture. A click, the arrow
keys or the two buttons choose. At most eight windows; the rest joins the last.

**Choices work there.** The choices block has its own window. A choice flies back to the centre,
is sent as the next message, and its answer can open a space of its own.

**One mark.** The icon, the small marks in the header and beside "thinking", and the sign-in and
loading pages show the dust ring. Below 48 px it is an SVG ring in the state's colour, as specks
would not read. The flat page keeps its large 3D orb.

## Consequences

- Nothing changes on the chat page, the flat page and phones: the reply is the explanation.
- The system prompt asks for 2 to 6 short parts, but the windows do not depend on it.
- No endpoint, data or package is added.
