import { describe, expect, it } from 'vitest';
import { keysForPath, linkKey, parseNote } from './markdown.js';

describe('parseNote', () => {
  it('reads frontmatter, title, tags and links like Obsidian', () => {
    const note = parseNote(
      'Projects/Relaunch/Plan.md',
      [
        '---',
        'title: Relaunch plan',
        'tags: [launch, "#Q3"]',
        'status: draft',
        '---',
        '# Heading that is not the title',
        '',
        'Depends on [[Roadmap]] and [[People/Ada Lovelace|Ada]], see [[Risks#Budget]].',
        '![[diagram.png]] and a [relative link](../Shared/Glossary.md#terms).',
        'Inline #design and #nested/tag, not #123 or an [external](https://example.com/x.md).',
        '```',
        'code with [[NotALink]] and #notatag',
        '```',
        'Also `#inline-code` is ignored.',
      ].join('\n'),
    );
    expect(note.title).toBe('Relaunch plan');
    expect(note.frontmatter).toMatchObject({ status: 'draft' });
    expect(note.tags.sort()).toEqual(['design', 'launch', 'nested/tag', 'q3']);
    expect(note.links.sort()).toEqual(
      ['diagram.png', 'people/ada lovelace', 'projects/shared/glossary', 'risks', 'roadmap'].sort(),
    );
  });

  it('falls back to the first heading, then the file name', () => {
    expect(parseNote('a/Note.md', 'Intro\n\n# Real title\ntext').title).toBe('Real title');
    expect(parseNote('a/Daily 2026-12-10.md', 'no heading').title).toBe('Daily 2026-12-10');
  });

  it('keeps notes with broken frontmatter', () => {
    const note = parseNote('x.md', '---\ntitle: [unclosed\n---\n# Still here');
    expect(note.frontmatter).toEqual({});
    expect(note.title).toBe('Still here');
  });
});

describe('link keys', () => {
  it('normalises targets and offers full-path and name keys', () => {
    expect(linkKey('Folder\\Note.MD')).toBe('folder/note');
    expect(keysForPath('Projects/Plan.md')).toEqual(['projects/plan', 'plan']);
    expect(keysForPath('Plan.md')).toEqual(['plan']);
  });
});
