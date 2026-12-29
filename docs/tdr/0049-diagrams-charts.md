# TDR 0049 — Diagrams and charts in replies

Status: Accepted (2026-12-23)

## Context

Spec §5.4 lists diagrams, charts and interactive visualisations among the forms the AI should
choose for its output. M42 made replies rich text (TDR 0048). Steps, flows and numbers still
came as words or tables. Common tools (Mermaid, chart libraries) render from text into
markup or run a layout engine in the page; a reply is untrusted text, and the chat must stay
light and work on a phone.

## Decision

**A reply describes; the app draws.** Two more fenced block kinds, checked before drawing:

- ` ```diagram `: one arrow per line, `Step A -> Step B` or `Step A -> Step B: label`; a
  line with only a name adds a step. At most 40 steps and 80 arrows.
- ` ```chart `: JSON `{type: bar|line, title?, unit?, x: [...], series: [{name, values}]}`,
  one value (or `null` for none) per x, at most 6 series and 60 values. Checked with zod.

Both are drawn as SVG by React components; every name is set as text, never as markup.
Nothing in a block runs, and nothing is fetched.

**Diagrams.** A layered layout of our own: steps flow top to bottom; a depth-first walk turns
back the arrows that close a loop, which are drawn dashed around the right side; each step
sits one layer below its lowest predecessor; steps in a layer are ordered by where their
neighbours are (a few sweeps). Step names wrap to three lines. The diagram keeps its natural
size so text stays readable and scrolls sideways inside its frame on a narrow screen; the page
never does. Screen readers get the arrows in words.

**Charts follow the data-viz rules.** Bar charts are horizontal (category names fit on a
phone), with bars at most 16px thick, a 4px rounded data end, a 2px gap between the bars of a
group and a value at the tip when there is one series. Line charts use 2px lines, an end dot
with a ring in the background colour, end values for up to four series (skipped where they
would touch), and gaps for missing values; a lone value shows as a dot. Grid lines are
hairlines; tick values are round. Two or more series get a legend. Series use six fixed colour
slots, validated for colour blindness against the app's dark and light backgrounds; text
never uses a series colour. Every chart has a tooltip on hover and keyboard focus (bars per
row, lines by a crosshair moved with the pointer or the arrow keys) and a "Show as table"
view with every value. Charts measure their frame and redraw to fit it.

**While a reply is written** an unfinished last block shows "Drawing…"; a block that cannot be
drawn shows a short note and the text the assistant wrote.

**The model is told** about both blocks, to use only numbers it actually has, and never to
invent data for a chart.

## Consequences

- No new runtime dependency; the layout suits the small diagrams a reply holds, not large
  graphs (edges that skip layers may cross steps).
- 3D views (M44) use the same pattern: a checked description, drawn by the app.
