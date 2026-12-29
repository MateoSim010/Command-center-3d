/** Bump when the chunking rules change, so notes are re-chunked on their next sync. */
export const CHUNK_VERSION = 1;
export const MAX_CHUNK_CHARS = 1500;
export const MAX_CHUNKS_PER_NOTE = 200;

export interface Chunk {
  ordinal: number;
  /** Heading path, "A › B"; null for text before the first heading. */
  heading: string | null;
  content: string;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^(```|~~~)/;

/** Splits text longer than the limit at paragraph breaks, then at spaces. */
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const out: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = '';
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    if (current && current.length + paragraph.length + 2 > MAX_CHUNK_CHARS) flush();
    if (paragraph.length <= MAX_CHUNK_CHARS) {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
      continue;
    }
    flush();
    let rest = paragraph;
    while (rest.length > MAX_CHUNK_CHARS) {
      const cut = rest.lastIndexOf(' ', MAX_CHUNK_CHARS);
      const at = cut > MAX_CHUNK_CHARS / 2 ? cut : MAX_CHUNK_CHARS;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at);
    }
    current = rest;
  }
  flush();
  return out;
}

/**
 * Splits a Markdown note into sections for retrieval: one per heading (keeping the path of
 * parent headings), long sections split further at paragraphs. Frontmatter is left out; code
 * blocks are kept whole where they fit, and headings inside them are not treated as headings.
 */
export function chunkNote(markdown: string): Chunk[] {
  const body = markdown.replace(FRONTMATTER, '');
  const sections: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
  const path: string[] = [];
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (FENCE.test(line)) inFence = !inFence;
    const h = inFence ? null : HEADING.exec(line);
    if (h) {
      const level = (h[1] ?? '#').length;
      path.length = level - 1;
      path[level - 1] = (h[2] ?? '').trim();
      sections.push({ heading: path.filter(Boolean).join(' › '), lines: [] });
    } else {
      sections.at(-1)?.lines.push(line);
    }
  }

  const chunks: Chunk[] = [];
  for (const s of sections) {
    const text = s.lines.join('\n').trim();
    if (!text) continue;
    for (const part of splitLong(text)) {
      chunks.push({ ordinal: chunks.length, heading: s.heading, content: part });
      if (chunks.length >= MAX_CHUNKS_PER_NOTE) return chunks;
    }
  }
  return chunks;
}
