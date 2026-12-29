import type { MessageRouting } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { de } from './de.js';
import { en, type MessageKey } from './en.js';
import { nl } from './nl.js';
import { candidateNote, routingReason } from './routing.js';

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

describe('translations', () => {
  it.each([
    ['nl', nl],
    ['de', de],
  ])('%s keeps every placeholder and leaves nothing empty', (_, dictionary) => {
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(dictionary[key].trim(), key).not.toBe('');
      expect(placeholders(dictionary[key]), key).toEqual(placeholders(en[key]));
    }
  });

  it('explains the choice of a model in the language of the app', () => {
    const routing: MessageRouting = {
      mode: 'auto',
      model: 'm',
      reason: 'Contains code, asks for a review: M is the cheapest model that fits.',
      signals: ['contains code', 'asks for a review'],
      candidates: [],
    };
    const name = () => 'M';
    expect(routingReason(routing, 'en', name)).toBe(routing.reason);
    expect(routingReason(routing, 'nl', name)).toBe(
      'Bevat code, vraagt om een review: M is het goedkoopste geschikte model.',
    );
    expect(routingReason(routing, 'de', name)).toBe(
      'Enthält Code, bittet um eine Prüfung: M ist das günstigste geeignete Modell.',
    );
    expect(candidateNote('project default', 'de')).toBe('Projektstandard');
  });
});
