import { describe, expect, it } from 'vitest';
import { chunkNote, MAX_CHUNK_CHARS } from './chunks.js';

describe('chunkNote', () => {
  it('splits by heading, keeps the heading path and leaves out frontmatter', () => {
    const chunks = chunkNote(
      [
        '---',
        'title: Plan',
        '---',
        'Intro before any heading.',
        '# Plan',
        'Overview.',
        '## Risks',
        'Supplier delays.',
        '```',
        '# not a heading',
        '```',
        '## Budget',
        '',
        '# Next',
        'Ship it.',
      ].join('\n'),
    );
    expect(chunks.map((c) => [c.heading, c.content])).toEqual([
      [null, 'Intro before any heading.'],
      ['Plan', 'Overview.'],
      ['Plan › Risks', 'Supplier delays.\n```\n# not a heading\n```'],
      ['Next', 'Ship it.'],
    ]);
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1, 2, 3]);
  });

  it('splits long sections at paragraphs and very long paragraphs at spaces', () => {
    const paragraph = 'word '.repeat(200).trim(); // ~1000 chars
    const long = 'x'.repeat(MAX_CHUNK_CHARS * 2 + 10);
    const chunks = chunkNote(`# A\n${paragraph}\n\n${paragraph}\n\n${paragraph}\n\n${long}`);
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    for (const c of chunks) {
      expect(c.heading).toBe('A');
      expect(c.content.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    }
    expect(chunks.map((c) => c.content).join('')).toContain('word word');
  });

  it('returns nothing for empty notes', () => {
    expect(chunkNote('---\ntitle: x\n---\n\n')).toEqual([]);
  });
});
