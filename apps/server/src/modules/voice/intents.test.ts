import { describe, expect, it } from 'vitest';
import {
  asLanguage,
  confirmation,
  findByName,
  fold,
  looksLikeAction,
  phrases,
  statusQuestion,
  webRequest,
} from './intents.js';

describe('spoken commands without AI', () => {
  it('folds what was heard for comparing', () => {
    expect(fold('Što me čeka?')).toBe('sto me ceka');
    expect(fold('  Ja,  doe maar! ')).toBe('ja doe maar');
  });

  it('hears yes and no in three languages, and nothing else', () => {
    for (const yes of ['Ja.', 'Doe maar', 'yes', 'Sure!', 'Da', 'Može']) {
      expect(confirmation(yes)).toBe(true);
    }
    for (const no of ['Nee.', 'Laat maar', 'no', 'Cancel', 'Ne', 'Nemoj']) {
      expect(confirmation(no)).toBe(false);
    }
    expect(confirmation('Ja, maar dan voor project Website')).toBeNull();
    expect(confirmation('Hoe laat is het?')).toBeNull();
  });

  it('recognises status questions, with or without a project', () => {
    expect(statusQuestion('Wat wacht er op mij?')).toEqual({ project: null });
    expect(statusQuestion('Moet ik nog iets goedkeuren?')).toEqual({ project: null });
    expect(statusQuestion('Hoe staat het met project Website?')).toEqual({ project: 'website' });
    expect(statusQuestion('What needs me?')).toEqual({ project: null });
    expect(statusQuestion('How is Website going?')).toEqual({ project: 'website' });
    expect(statusQuestion('Što me čeka?')).toEqual({ project: null });
    expect(statusQuestion('Status projekta Web shop')).toEqual({ project: 'web shop' });
    expect(statusQuestion('Wat is de hoofdstad van Kroatië?')).toBeNull();
  });

  it('marks requests that ask to start something', () => {
    expect(looksLikeAction('Start de researcher op project Website: zoek hosting')).toBe(true);
    expect(looksLikeAction('Draai de backup workflow')).toBe(true);
    expect(looksLikeAction('Maak een plan voor de lancering')).toBe(true);
    expect(looksLikeAction('Run the daily report')).toBe(true);
    expect(looksLikeAction('Pokreni istraživača')).toBe(true);
    expect(looksLikeAction('Hoe laat is het?')).toBe(false);
    expect(looksLikeAction('Wat is een goede startpagina?')).toBe(false);
  });

  it('hears a request to search the web (M46)', () => {
    for (const said of [
      'Zoek op internet hoe laat de Albert Heijn sluit',
      'kijk even online wat het weer morgen wordt',
      'search the web for when the race starts',
      'look it up online: the price of bitcoin',
      'Potraži na internetu vremensku prognozu',
    ]) {
      expect(webRequest(said), said).toBe(true);
    }
    for (const said of [
      'wat is de hoofdstad van Frankrijk',
      'start the Researcher',
      'zoek mijn notities',
    ]) {
      expect(webRequest(said), said).toBe(false);
    }
  });

  it('finds things by the name that was spoken, despite small mistakes', () => {
    const projects = [{ name: 'Website' }, { name: 'Web shop' }, { name: 'Huis verbouwing' }];
    const name = (p: { name: string }) => p.name;
    expect(findByName(projects, 'website', name)?.name).toBe('Website');
    expect(findByName(projects, 'Web site', name)?.name).toBe('Website');
    expect(findByName(projects, 'webshop', name)?.name).toBe('Web shop');
    expect(findByName(projects, 'verbouwing', name)?.name).toBe('Huis verbouwing');
    expect(findByName(projects, 'Researcher', name)).toBeNull();
    expect(findByName(projects, '', name)).toBeNull();
  });

  it('says the status in the language of the question', () => {
    const counts = { project: null, approvals: 2, runsRunning: 1, plansActive: 0, failures: 0 };
    expect(phrases('nl').status(counts)).toBe('2 goedkeuringen wachten op je, 1 agent werkt nog.');
    expect(phrases('en').status({ ...counts, project: 'Website' })).toBe(
      'For Website: 2 approvals are waiting for you, 1 agent is still working.',
    );
    expect(phrases('hr').status({ ...counts, approvals: 0, runsRunning: 0 })).toBe(
      'Ništa te ne čeka.',
    );
    expect(asLanguage('fr')).toBe('nl');
  });
});
