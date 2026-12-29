import { posix } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ParsedNote {
  title: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  /** Normalised link targets (lower case, "/"-separated, no ".md", no heading or alias). */
  links: string[];
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const WIKILINK = /!?\[\[([^\]\n]+?)\]\]/g;
const MD_LINK = /\[[^\]\n]*\]\(([^)\s]+\.md)(?:#[^)]*)?\)/gi;
const HEADING_1 = /^#[ \t]+(.+?)[ \t#]*$/m;
// Obsidian tags: letters, digits, _, -, / (nesting); at least one non-digit.
const TAG = /(?:^|[\s(])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;

/** Normalised key for a note path or link target: lower case, no ".md", "/" separators. */
export function linkKey(target: string): string {
  return target
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.?\/+/, '')
    .replace(/\.md$/i, '')
    .toLowerCase();
}

/** The keys under which other notes can link to `path`: the full path and the bare name. */
export function keysForPath(path: string): string[] {
  const full = linkKey(path);
  const name = full.split('/').pop() ?? full;
  return full === name ? [full] : [full, name];
}

function stripCode(markdown: string): string {
  return markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
}

function asStrings(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/[,\s]+/).filter(Boolean);
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

/**
 * Reads what Obsidian reads from a note: YAML frontmatter, title, tags (frontmatter and inline)
 * and links ([[wikilinks]], ![[embeds]] and relative Markdown links to .md files). The note text
 * itself is never changed. Invalid frontmatter is ignored rather than failing the note.
 */
export function parseNote(path: string, markdown: string): ParsedNote {
  let frontmatter: Record<string, unknown> = {};
  let body = markdown;
  const fm = FRONTMATTER.exec(markdown);
  if (fm) {
    body = markdown.slice(fm[0].length);
    try {
      const parsed: unknown = parseYaml(fm[1] ?? '', { maxAliasCount: 50 });
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        frontmatter = parsed as Record<string, unknown>;
      }
    } catch {
      // Keep the note; just without frontmatter.
    }
  }

  const prose = stripCode(body);
  const fileName = posix.basename(path).replace(/\.md$/i, '');
  const fmTitle = typeof frontmatter.title === 'string' ? frontmatter.title.trim() : '';
  const heading = HEADING_1.exec(prose)?.[1]?.trim() ?? '';
  const title = (fmTitle || heading || fileName).slice(0, 300);

  const tags = new Set<string>();
  for (const t of [...asStrings(frontmatter.tags), ...asStrings(frontmatter.tag)]) {
    const clean = t.replace(/^#/, '').trim().toLowerCase();
    if (clean) tags.add(clean);
  }
  for (const m of prose.matchAll(TAG)) tags.add((m[1] ?? '').toLowerCase());

  const links = new Set<string>();
  for (const m of prose.matchAll(WIKILINK)) {
    const target = (m[1] ?? '').split('|')[0]?.split('#')[0]?.trim() ?? '';
    if (target) links.add(linkKey(target));
  }
  const dir = posix.dirname(path);
  for (const m of prose.matchAll(MD_LINK)) {
    const raw = m[1] ?? '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue; // http:, file:, …
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Keep it as written.
    }
    const resolved = posix.normalize(posix.join(dir === '.' ? '' : dir, decoded));
    if (!resolved.startsWith('..')) links.add(linkKey(resolved));
  }
  links.delete('');

  return { title, frontmatter, tags: [...tags].slice(0, 200), links: [...links].slice(0, 1000) };
}
