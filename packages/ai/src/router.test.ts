import { describe, expect, it } from 'vitest';
import { ANTHROPIC_MODELS } from './anthropic.js';
import { analyzeRequest, routeModel, RoutingError } from './router.js';
import type { ChatTurn, ModelInfo } from './types.js';

const ask = (content: string, history: ChatTurn[] = []): ChatTurn[] => [
  ...history,
  { role: 'user', content },
];
const route = (
  turns: ChatTurn[],
  extra: { requested?: string; projectDefault?: string | null } = {},
) => routeModel({ models: ANTHROPIC_MODELS, turns, ...extra });

describe('routeModel', () => {
  it('sends short, simple requests to the cheapest fast model', () => {
    const d = route(ask('What is the capital of the Netherlands?'));
    expect(d).toMatchObject({ mode: 'auto', model: { id: 'claude-haiku-5-5' } });
    expect(d.reason).toBe('Short, simple request: Claude Haiku 5.5 is the cheapest fast model.');
  });

  it('sends everyday requests to the balanced model', () => {
    const d = route(ask('Write a friendly reminder email to the team. '.repeat(10)));
    expect(d.model.id).toBe('claude-sonnet-5-5');
    expect(d.signals).toEqual(['everyday request']);
  });

  it.each([
    ['Can you review this function?\n```ts\nconst a = () => 1;\n```', 'contains code'],
    ['Analyseer de risico’s van ons lanceerplan', 'asks for analysis'],
    ['Design the architecture for a plugin system', 'asks for architecture'],
    ['x'.repeat(1600), 'long request'],
  ])('sends deep work to the most capable model: %s', (content, signal) => {
    const d = route(ask(content));
    expect(d.model.id).toBe('claude-opus-5-5');
    expect(d.signals).toContain(signal);
    expect(d.candidates.find((c) => c.model === 'claude-haiku-5-5')?.note).toBe(
      'not capable enough for this request',
    );
  });

  it('treats long conversations as deep work', () => {
    const history: ChatTurn[] = Array.from({ length: 14 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: 'ok',
    }));
    expect(route(ask('and now?', history)).signals).toContain('long conversation');
  });

  it('lets the user override, and a project default applies when the user does not', () => {
    expect(route(ask('hi'), { requested: 'claude-opus-5-5' })).toMatchObject({
      mode: 'manual',
      model: { id: 'claude-opus-5-5' },
      reason: 'You chose Claude Opus 5.5.',
    });
    expect(route(ask('hi'), { projectDefault: 'claude-sonnet-5-5' })).toMatchObject({
      mode: 'project',
      model: { id: 'claude-sonnet-5-5' },
    });
    expect(
      route(ask('hi'), { requested: 'claude-haiku-5-5', projectDefault: 'claude-opus-5-5' }).mode,
    ).toBe('manual');
    // A default that is no longer offered falls back to automatic routing.
    expect(route(ask('hi'), { projectDefault: 'retired-model' }).mode).toBe('auto');
  });

  it('moves up, never down, when the cheaper model cannot hold the conversation', () => {
    const small: ModelInfo = { ...ANTHROPIC_MODELS[2]!, contextWindow: 1000 };
    const models = [ANTHROPIC_MODELS[0]!, ANTHROPIC_MODELS[1]!, small];
    const history: ChatTurn[] = [
      { role: 'user', content: 'x'.repeat(4000) },
      { role: 'assistant', content: 'ok' },
    ];
    const d = routeModel({ models, turns: ask('thanks', history) });
    expect(d.model.id).toBe('claude-sonnet-5-5');
    expect(d.reason).toContain('can hold this conversation');
    expect(d.candidates.find((c) => c.model === small.id)?.note).toBe(
      'conversation too long for its context window',
    );
  });

  it('uses the most capable model available when none is capable enough, and says so', () => {
    const local = (id: string, tier: ModelInfo['tier']): ModelInfo => ({
      ...ANTHROPIC_MODELS[2]!,
      id,
      provider: 'ollama',
      displayName: id,
      tier,
      contextWindow: 8192,
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
    });
    const models = [local('ollama/small', 'fast'), local('ollama/medium', 'balanced')];
    const d = routeModel({ models, turns: ask('Analyse the trade-offs of our launch plan') });
    expect(d.model.id).toBe('ollama/medium');
    expect(d.reason).toBe(
      'Asks for analysis: no most capable model is connected, so ollama/medium is the most capable one available.',
    );
    expect(d.candidates).toEqual([
      { model: 'ollama/small', selected: false, note: 'less capable' },
      { model: 'ollama/medium', selected: true, note: 'best available' },
    ]);
    // Free local models win the simple requests they can handle.
    const all = [...ANTHROPIC_MODELS, ...models];
    expect(routeModel({ models: all, turns: ask('hi') }).model.id).toBe('ollama/small');
    expect(routeModel({ models: all, turns: ask('Analyse this') }).model.id).toBe(
      'claude-opus-5-5',
    );
  });

  it('refuses unknown models and conversations no model can hold', () => {
    expect(() => route(ask('hi'), { requested: 'gpt-imaginary' })).toThrow(RoutingError);
    const tiny = ANTHROPIC_MODELS.map((m) => ({ ...m, contextWindow: 10 }));
    expect(() => routeModel({ models: tiny, turns: ask('x'.repeat(100)) })).toThrow(/too long/);
    expect(() => routeModel({ models: [], turns: ask('hi') })).toThrow(/No AI provider/);
  });
});

describe('analyzeRequest', () => {
  it('does not flag prose that merely mentions a keyword-like word', () => {
    expect(analyzeRequest(ask('Thanks, let us return to this later')).needs).toBe('fast');
  });

  it('respects a minimum tier for agents, preferring a free local model of that tier', () => {
    const local: ModelInfo = {
      id: 'ollama/qwen2.5:7b',
      provider: 'ollama',
      displayName: 'qwen2.5:7b (local)',
      tier: 'balanced',
      contextWindow: 8192,
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
      cacheReadPricePerMTok: 0,
      description: '',
    };
    const turns = [{ role: 'user' as const, content: 'When is the launch?' }];
    const agent = { turns, minTier: 'balanced' as const, minTierReason: 'agent work with tools' };
    expect(routeModel({ models: ANTHROPIC_MODELS, ...agent }).model.id).toBe('claude-sonnet-5-5');
    const withLocal = routeModel({ models: [...ANTHROPIC_MODELS, local], ...agent });
    expect(withLocal.model.id).toBe('ollama/qwen2.5:7b');
    expect(withLocal.reason).toMatch(/^Agent work with tools: /);
    // Without the minimum, the same short question goes to the fast tier.
    expect(routeModel({ models: ANTHROPIC_MODELS, turns }).model.id).toBe('claude-haiku-5-5');
  });
});
