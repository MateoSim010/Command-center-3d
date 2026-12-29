import type { ChatTurn, ModelInfo } from './types.js';

/**
 * Rule-based model routing (spec §7.3). Deterministic and explainable: every decision says
 * which signals it saw and why each candidate was or was not chosen.
 *
 * Order of precedence: the user's explicit choice, then the project default, then automatic
 * selection. Automatic selection picks the cheapest model of the tier the request needs and
 * only ever moves *up* a tier when a model is unsuitable (e.g. context too large) — it never
 * silently falls back to a weaker model.
 */

export type RoutingMode = 'auto' | 'manual' | 'project';

export interface RoutingInput {
  /** Models of connected providers. */
  models: ModelInfo[];
  /** The conversation to answer; the last turn is the user's request. */
  turns: ChatTurn[];
  /** Explicit user choice, if any. */
  requested?: string | undefined;
  /** The project's default model, if any. */
  projectDefault?: string | null | undefined;
  /** Automatic choice never goes below this tier (agents: multi-step work with tools). */
  minTier?: ModelInfo['tier'] | undefined;
  /** Shown as the reason for raising the tier to `minTier`. */
  minTierReason?: string | undefined;
}

export interface RoutingDecision {
  mode: RoutingMode;
  model: ModelInfo;
  /** One sentence for the UI. */
  reason: string;
  /** What the router noticed about the request (auto mode). */
  signals: string[];
  candidates: { model: string; selected: boolean; note: string }[];
}

export class RoutingError extends Error {
  constructor(
    readonly code: 'unknown_model' | 'no_models' | 'context_too_large',
    message: string,
  ) {
    super(message);
  }
}

const TIER_ORDER: ModelInfo['tier'][] = ['fast', 'balanced', 'frontier'];
const TIER_LABEL: Record<ModelInfo['tier'], string> = {
  fast: 'fast',
  balanced: 'balanced',
  frontier: 'most capable',
};

/** Rough token estimate (≈4 characters per token) — enough to compare against context windows. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Keeps ~20% of the window free for the reply and system prompt. */
const CONTEXT_HEADROOM = 0.8;

/**
 * Word prefixes that usually mean multi-step reasoning, with the label shown to the user.
 * English and Dutch ("analy" matches analyse, analysis, analyseer).
 */
const DEEP_TASK_WORDS: [prefix: string, label: string][] = [
  ['analy', 'analysis'],
  ['architect', 'architecture'],
  ['design', 'design'],
  ['ontwerp', 'design'],
  ['debug', 'debugging'],
  ['refactor', 'refactoring'],
  ['review', 'a review'],
  ['strateg', 'strategy'],
  ['prove', 'a proof'],
  ['bewijs', 'a proof'],
  ['compare', 'a comparison'],
  ['vergelijk', 'a comparison'],
  ['trade-off', 'trade-offs'],
  ['tradeoff', 'trade-offs'],
  ['afweging', 'trade-offs'],
  ['optimi', 'optimisation'],
  ['step by step', 'step-by-step reasoning'],
  ['stap voor stap', 'step-by-step reasoning'],
];

const CODE_PATTERN = /```|\b(function|const|let|class|def|import|return|SELECT|async)\b.*[({;=]/;

export function analyzeRequest(turns: ChatTurn[]): {
  signals: string[];
  needs: ModelInfo['tier'];
  contextTokens: number;
} {
  const last = turns.at(-1)?.content ?? '';
  const lower = last.toLowerCase();
  const contextTokens = turns.reduce((n, t) => n + estimateTokens(t.content), 0);
  const signals: string[] = [];

  if (CODE_PATTERN.test(last)) signals.push('contains code');
  if (last.length > 1500) signals.push('long request');
  const deep = DEEP_TASK_WORDS.find(([prefix]) => lower.includes(prefix));
  if (deep) signals.push(`asks for ${deep[1]}`);
  if (turns.length > 12) signals.push('long conversation');
  if (contextTokens > 50_000) signals.push('large context');

  if (signals.length > 0) return { signals, needs: 'frontier', contextTokens };

  const simple = last.length <= 280 && turns.length <= 6;
  if (simple) return { signals: ['short, simple request'], needs: 'fast', contextTokens };
  return { signals: ['everyday request'], needs: 'balanced', contextTokens };
}

function fits(model: ModelInfo, contextTokens: number): boolean {
  return contextTokens <= model.contextWindow * CONTEXT_HEADROOM;
}

function cheapestFirst(a: ModelInfo, b: ModelInfo): number {
  return a.inputPricePerMTok + a.outputPricePerMTok - (b.inputPricePerMTok + b.outputPricePerMTok);
}

export function routeModel(input: RoutingInput): RoutingDecision {
  const { models, turns } = input;
  if (models.length === 0) throw new RoutingError('no_models', 'No AI provider is connected');
  const contextTokens = turns.reduce((n, t) => n + estimateTokens(t.content), 0);

  const fixed = (mode: 'manual' | 'project', id: string): RoutingDecision => {
    const model = models.find((m) => m.id === id);
    if (!model) throw new RoutingError('unknown_model', 'Unknown model');
    if (!fits(model, contextTokens)) {
      throw new RoutingError(
        'context_too_large',
        `This conversation is too long for ${model.displayName}`,
      );
    }
    return {
      mode,
      model,
      reason:
        mode === 'manual'
          ? `You chose ${model.displayName}.`
          : `${model.displayName} is this project's default model.`,
      signals: [],
      candidates: models.map((m) => ({
        model: m.id,
        selected: m.id === model.id,
        note: m.id === model.id ? (mode === 'manual' ? 'your choice' : 'project default') : '',
      })),
    };
  };

  if (input.requested) return fixed('manual', input.requested);
  // A project default that is no longer offered is ignored rather than blocking replies.
  if (input.projectDefault && models.some((m) => m.id === input.projectDefault)) {
    return fixed('project', input.projectDefault);
  }

  const analysis = analyzeRequest(turns);
  let { signals, needs } = analysis;
  if (input.minTier && TIER_ORDER.indexOf(input.minTier) > TIER_ORDER.indexOf(needs)) {
    needs = input.minTier;
    signals = [input.minTierReason ?? `needs at least a ${TIER_LABEL[needs]} model`];
  }
  const minTier = TIER_ORDER.indexOf(needs);
  const ranked = [...models].sort(
    (a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || cheapestFirst(a, b),
  );
  // When no connected model is capable enough (e.g. only small local models), use the most
  // capable one that fits and say so, rather than refusing to answer.
  const capable = ranked.find(
    (m) => TIER_ORDER.indexOf(m.tier) >= minTier && fits(m, contextTokens),
  );
  const bestAvailable = capable
    ? undefined
    : [...ranked].reverse().find((m) => fits(m, contextTokens));
  const chosen = capable ?? bestAvailable;
  if (!chosen) {
    throw new RoutingError(
      'context_too_large',
      'This conversation is too long for the available models',
    );
  }

  const candidates = ranked.map((m) => {
    const tierIdx = TIER_ORDER.indexOf(m.tier);
    let note: string;
    if (m.id === chosen.id) note = bestAvailable ? 'best available' : 'selected';
    else if (!fits(m, contextTokens)) note = 'conversation too long for its context window';
    else if (tierIdx < minTier && !bestAvailable) note = 'not capable enough for this request';
    else if (tierIdx < TIER_ORDER.indexOf(chosen.tier)) note = 'less capable';
    else note = 'more expensive than needed';
    return { model: m.id, selected: m.id === chosen.id, note };
  });

  const upgraded = TIER_ORDER.indexOf(chosen.tier) > minTier;
  const why = signals.join(', ');
  return {
    mode: 'auto',
    model: chosen,
    reason:
      `${why.charAt(0).toUpperCase()}${why.slice(1)}: ` +
      (bestAvailable
        ? `no ${TIER_LABEL[needs]} model is connected, so ${chosen.displayName} is the most capable one available.`
        : upgraded
          ? `${chosen.displayName} is the cheapest suitable model that can hold this conversation.`
          : `${chosen.displayName} is the cheapest ${TIER_LABEL[needs]} model.`),
    signals,
    candidates,
  };
}
