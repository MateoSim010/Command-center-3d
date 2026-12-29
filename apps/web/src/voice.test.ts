import { describe, expect, it } from 'vitest';
import { speakableText, speechLang } from './voice.js';

describe('voice', () => {
  it('turns a reply into text worth hearing', () => {
    expect(
      speakableText(
        [
          '## Plan',
          'Run **the tests** with `pnpm test`; see [the docs](https://example.com/docs).',
          '- first',
          '1. second',
          '```ts',
          'const secret = 1;',
          '```',
          'More at https://example.com/a?b=c.',
        ].join('\n'),
      ),
    ).toBe(
      'Plan\nRun the tests with pnpm test; see the docs.\nfirst\nsecond\n(code)\nMore at (link)',
    );
  });

  it('speaks in the app’s language', () => {
    expect(speechLang('nl')).toBe('nl-NL');
    expect(speechLang('en')).toBe('en-US');
  });
});
