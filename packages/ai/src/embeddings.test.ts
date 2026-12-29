import { describe, expect, it } from 'vitest';
import { documentText, EMBED_MAX_CHARS, queryText, sameModel } from './embeddings.js';
import { fakeEmbedding } from './testing/mock-ollama.js';

const section = { title: 'Plan', heading: 'Risks', content: 'The launch slipped.' };

describe('embedding texts', () => {
  it('uses each model’s own instructions for sections and questions', () => {
    expect(documentText('embeddinggemma', section)).toBe(
      'title: Plan › Risks | text: The launch slipped.',
    );
    expect(queryText('embeddinggemma:latest', 'why?')).toBe('task: search result | query: why?');
    expect(documentText('nomic-embed-text:v1.5', section)).toMatch(/^search_document: Plan/);
    expect(queryText('nomic-embed-text', 'why?')).toBe('search_query: why?');
    expect(documentText('bge-m3', { ...section, heading: null })).toBe(
      'Plan\n\nThe launch slipped.',
    );
  });

  it('caps long sections', () => {
    const long = documentText('bge-m3', { ...section, content: 'x'.repeat(10_000) });
    expect(long.length).toBeLessThan(EMBED_MAX_CHARS + 50);
  });

  it('matches installed names with or without a tag', () => {
    expect(sameModel('bge-m3:latest', 'bge-m3')).toBe(true);
    expect(sameModel('bge-m3', 'bge-m3:latest')).toBe(true);
    expect(sameModel('nomic-embed-text:v1.5', 'nomic-embed-text')).toBe(false);
  });
});

describe('the test embedding model', () => {
  const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
  it('puts paraphrases close together and unrelated text far apart', () => {
    const q = fakeEmbedding('Why was the launch postponed?');
    expect(cos(q, fakeEmbedding('The release was delayed by two weeks'))).toBeGreaterThan(0.5);
    expect(cos(q, fakeEmbedding('Groceries: milk, eggs, bread'))).toBeLessThan(0.2);
  });
});
