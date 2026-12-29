import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { highlight } from './highlight.js';
import { Markdown, parseChoices, plainText, safeHref } from './Markdown.js';

vi.mock('../i18n/index.js', () => ({ useT: () => (key: string) => key }));

const html = (text: string, onChoose?: (o: string) => void) =>
  renderToStaticMarkup(<Markdown text={text} onChoose={onChoose} />);

describe('Markdown (M42)', () => {
  it('shows headings, lists, emphasis, tables and code', () => {
    const out = html(
      [
        '# Plan',
        'Some **bold** and *soft* text with `code`.',
        '',
        '- one',
        '- two',
        '',
        '| Name | Cost |',
        '| ---- | ---: |',
        '| A    | 3    |',
        '',
        '```ts',
        'const x = 1; // note',
        '```',
      ].join('\n'),
    );
    expect(out).toContain('<h3');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<em>soft</em>');
    expect(out).toContain('<li class="break-words">one</li>');
    expect(out).toContain('<table');
    expect(out).toContain('text-right');
    expect(out).toContain('<span class="hl-keyword">const</span>');
    expect(out).toContain('<span class="hl-comment">// note</span>');
  });

  it('never puts HTML from a reply on the page', () => {
    const out = html(
      '<img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n[click](javascript:alert(3)) ![pic](https://tracker.example/p.png)',
    );
    expect(out).not.toMatch(/<img|<script|\sonerror="|href="javascript/i);
    expect(out).toContain('&lt;script&gt;');
    // A picture is never loaded: it becomes a link.
    expect(out).toContain('href="https://tracker.example/p.png"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it('allows only http(s) and mailto links', () => {
    expect(safeHref('https://a.example')).toBe('https://a.example');
    expect(safeHref('mailto:x@example.com')).toBe('mailto:x@example.com');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('/settings')).toBeNull();
  });

  it('turns a choices block into buttons, enabled only with onChoose', () => {
    expect(parseChoices('Which one?\n- PostgreSQL\n- SQLite')).toEqual({
      question: 'Which one?',
      options: ['PostgreSQL', 'SQLite'],
    });
    expect(parseChoices('- only one')).toBeNull();
    expect(
      parseChoices(Array.from({ length: 9 }, (_, i) => `- o${i}`).join('\n'))!.options,
    ).toHaveLength(6);
    const text = 'Pick:\n\n```choices\nWhich database?\n- PostgreSQL\n- SQLite\n```';
    const on = html(text, () => {});
    expect(on).toContain('role="group"');
    expect(on).toContain('>PostgreSQL</button>');
    expect(on).not.toContain('disabled=""');
    expect(html(text)).toContain('disabled=""');
  });

  it('reads aloud only the words', () => {
    expect(
      plainText(
        '# Title\n\nSome **bold** text.\n\n```js\nconst x = 1;\n```\n\n```choices\nWhich?\n- A\n- B\n```',
      ),
    ).toBe('Title\nSome bold text.\nWhich?. A. B');
  });

  it('colours code by language and leaves unknown languages alone', () => {
    const parts = highlight('def f():\n    return "x"  # done', 'python');
    expect(parts.filter((p) => p.kind === 'keyword').map((p) => p.text)).toEqual(['def', 'return']);
    expect(parts.find((p) => p.kind === 'string')!.text).toBe('"x"');
    expect(parts.find((p) => p.kind === 'comment')!.text).toBe('# done');
    expect(highlight('anything', 'brainfuck')).toEqual([{ text: 'anything', kind: null }]);
  });

  it('shows a space block only where the page says how (M48)', () => {
    const text = 'Look.\n\n```space\n{"kind":"analytics"}\n```';
    expect(html(text)).not.toContain('analytics');
    const out = renderToStaticMarkup(
      <Markdown text={text} space={(spec) => <b data-kind={spec.kind}>go</b>} />,
    );
    expect(out).toContain('data-kind="analytics"');
    expect(plainText(text)).toBe('Look.');
  });
});
