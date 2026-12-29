import { lexer, type Token, type Tokens } from 'marked';
import { z } from 'zod';
import { parseScene } from '../components/visuals/scene.js';
import { parseChart, parseDiagram } from '../components/visuals/specs.js';

/**
 * Spaces (Phase 8 · M48, TDR 0054): a reply can ask to take the owner somewhere, in a fenced
 * block. Like every block, it only describes where to go; the app checks it and shows the
 * place with the owner's own data. Nothing in it runs, and no data is sent for it.
 *
 * ```space
 * {"kind": "analytics", "title": "Spending this month"}
 * ```
 */

export const SPACE_KINDS = [
  'explain',
  'analytics',
  'project',
  'knowledge',
  'agent',
  'task',
] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const spaceSpecSchema = z.object({
  kind: z.enum(SPACE_KINDS),
  /** A short title for the space; each kind has its own when there is none. */
  title: z.string().trim().min(1).max(80).optional(),
  /** project, agent and task: the name the owner used; matched against their own list here. */
  name: z.string().trim().min(1).max(80).optional(),
  /** agent and task, opened from the world (M60): exactly this one, if it is the owner's. */
  id: z.uuid().optional(),
  /** knowledge: what to search the notes for. */
  query: z.string().trim().min(1).max(120).optional(),
});
export type SpaceSpec = z.infer<typeof spaceSpecSchema>;

export function parseSpace(text: string): SpaceSpec | null {
  try {
    const r = spaceSpecSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

function tokens(text: string): Token[] {
  try {
    return lexer(text, { gfm: true });
  } catch {
    return [];
  }
}

const isSpaceBlock = (tok: Token) => tok.type === 'code' && (tok as Tokens.Code).lang === 'space';

/** The first readable space block of a reply, if it has one. */
export function findSpace(text: string): SpaceSpec | null {
  // Cheap check first: most replies have none.
  if (!text.includes('```space')) return null;
  for (const tok of tokens(text)) {
    if (isSpaceBlock(tok)) {
      const spec = parseSpace((tok as Tokens.Code).text);
      if (spec) return spec;
    }
  }
  return null;
}

/** The reply without its space blocks: what Jarvis says next to the space. */
export function withoutSpace(text: string): string {
  if (!text.includes('```space')) return text;
  return tokens(text)
    .filter((tok) => !isSpaceBlock(tok))
    .map((tok) => tok.raw)
    .join('')
    .trim();
}

/** At most this many text windows; the rest joins the last one. */
export const MAX_WINDOWS = 8;
/** Blocks the owner acts on, in the conversation itself: they never move into a space. */
const ACTIONS = new Set(['computer', 'screen', 'change']);

export interface ExplainWindow {
  title: string | null;
  /** Markdown. */
  text: string;
}
export interface ExplainPicture {
  title: string | null;
  /** The picture's own block, as Markdown. */
  text: string;
  /** The window whose text it came with, if that has any. */
  window: number | null;
}
export interface Explanation {
  title: string | null;
  windows: ExplainWindow[];
  pictures: ExplainPicture[];
  /** The choices block it ends with, as Markdown. */
  choices: string | null;
}

const lang = (tok: Token) => (tok.type === 'code' ? ((tok as Tokens.Code).lang ?? '') : '');
const plain = (text: string) => text.replace(/[*_`]/g, '').replace(/:$/, '').trim();

/** A heading (levels 1 to 3), or a line that is only bold text: models write both. */
function headingOf(tok: Token): string | null {
  if (tok.type === 'heading' && (tok as Tokens.Heading).depth <= 3) {
    return plain((tok as Tokens.Heading).text);
  }
  if (tok.type === 'paragraph') {
    const inner = (tok as Tokens.Paragraph).tokens;
    if (inner.length === 1 && inner[0]!.type === 'strong') {
      return plain((inner[0] as Tokens.Strong).text);
    }
  }
  return null;
}

/** A readable picture's title (null without one), or undefined when it is no picture. */
function pictureTitle(tok: Token): string | null | undefined {
  const text = tok.type === 'code' ? (tok as Tokens.Code).text : '';
  switch (lang(tok)) {
    case 'scene': {
      const scene = parseScene(text);
      return scene ? scene.title || null : undefined;
    }
    case 'chart': {
      const chart = parseChart(text);
      return chart ? chart.title || null : undefined;
    }
    case 'diagram':
      return parseDiagram(text) ? null : undefined;
    default:
      return undefined;
  }
}

/**
 * An explanation in windows (M48, TDR 0071): a window per heading, the text before the first
 * heading in its own; pictures (3D scenes, diagrams, charts) and choices are taken out, to
 * stand on their own. Without headings a picture closes the window that leads up to it.
 */
export function explanation(text: string): Explanation {
  const list = tokens(text).filter((tok) => !isSpaceBlock(tok) && !ACTIONS.has(lang(tok)));
  const byHeading = list.some((tok) => headingOf(tok) !== null);
  const out: Explanation = { title: null, windows: [], pictures: [], choices: null };
  let title: string | null = null;
  let body = '';
  let pictures: { title: string | null; text: string }[] = [];
  const close = () => {
    const words = body.trim();
    if (words) out.windows.push({ title, text: words });
    // A heading with nothing under it names the whole explanation.
    else if (title && pictures.length === 0) out.title ??= title;
    const window = words ? out.windows.length - 1 : null;
    for (const p of pictures) {
      out.pictures.push({ title: p.title ?? title, text: p.text, window });
    }
    title = null;
    body = '';
    pictures = [];
  };
  for (const tok of list) {
    const heading = headingOf(tok);
    const picture = pictureTitle(tok);
    if (heading !== null) {
      close();
      title = heading;
    } else if (picture !== undefined) {
      pictures.push({ title: picture, text: tok.raw.trim() });
      if (!byHeading) close();
    } else if (lang(tok) === 'choices') {
      out.choices = tok.raw.trim();
    } else {
      body += tok.raw;
    }
  }
  close();
  if (out.windows.length > MAX_WINDOWS) {
    const rest = out.windows.splice(MAX_WINDOWS - 1);
    out.windows.push({
      title: rest[0]!.title,
      text: rest
        .map((w, i) => (i > 0 && w.title ? `### ${w.title}\n\n${w.text}` : w.text))
        .join('\n\n'),
    });
    for (const p of out.pictures) {
      if (p.window !== null) p.window = Math.min(p.window, MAX_WINDOWS - 1);
    }
  }
  return out;
}

/**
 * Where a reply takes the owner in the world: the space it names, or, when it explains
 * something with a picture or in three or more headed parts, an explanation in windows. A reply
 * with something to start or approve stays in the conversation.
 */
export function spaceFor(text: string): SpaceSpec | null {
  const named = findSpace(text);
  if (named) return named;
  if (tokens(text).some((tok) => ACTIONS.has(lang(tok)))) return null;
  const e = explanation(text);
  const explains =
    (e.pictures.length > 0 && e.windows.length > 0) ||
    e.windows.filter((w) => w.title !== null).length >= 3;
  if (!explains) return null;
  const title = (e.title ?? e.pictures[0]?.title)?.slice(0, 80).trim();
  return title ? { kind: 'explain', title } : { kind: 'explain' };
}

const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The item whose name best matches what the owner (through the AI) called it: the same name,
 * then a name that holds it or is held by it, then the most words in common. Null when nothing
 * fits, so the space can offer the list instead of guessing.
 */
export function matchByName<T extends { name: string }>(
  items: readonly T[],
  name: string,
): T | null {
  const want = fold(name);
  if (!want) return null;
  const folded = items.map((item) => ({ item, name: fold(item.name) }));
  const exact = folded.find((f) => f.name === want);
  if (exact) return exact.item;
  const holds = folded
    .filter((f) => f.name && (f.name.includes(want) || want.includes(f.name)))
    .sort((a, b) => Math.abs(a.name.length - want.length) - Math.abs(b.name.length - want.length));
  if (holds[0]) return holds[0].item;
  const words = new Set(want.split(' ').filter((w) => w.length > 2));
  let best: { item: T; n: number } | null = null;
  for (const f of folded) {
    const n = f.name.split(' ').filter((w) => words.has(w)).length;
    if (n > 0 && (!best || n > best.n)) best = { item: f.item, n };
  }
  return best?.item ?? null;
}

/** The agent a space is about: by id when the world opened it, else by the name said. */
export function findAgent<T extends { id: string; name: string }>(
  agents: readonly T[],
  spec: SpaceSpec,
): T | null {
  if (spec.id) return agents.find((a) => a.id === spec.id) ?? null;
  return spec.name ? matchByName(agents, spec.name) : null;
}

/** The task a space is about: by id, else the task whose title fits the name best. */
export function findTask<T extends { id: string; title: string }>(
  tasks: readonly T[],
  spec: SpaceSpec,
): T | null {
  if (spec.id) return tasks.find((t) => t.id === spec.id) ?? null;
  if (!spec.name) return null;
  const named = tasks.map((task) => ({ task, name: task.title }));
  return matchByName(named, spec.name)?.task ?? null;
}
