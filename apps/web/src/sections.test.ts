import { describe, expect, it } from 'vitest';
import { sectionFor } from './sections.js';

describe('sectionFor', () => {
  it('finds the section of a page and of the pages below it', () => {
    expect(sectionFor('/projects')?.label).toBe('nav.projects');
    expect(sectionFor('/activity/tasks/123')?.label).toBe('nav.activity');
    expect(sectionFor('/')?.label).toBe('nav.commandCenter');
  });
  it('does not mistake a longer name for a section', () => {
    expect(sectionFor('/projectsandmore')).toBeUndefined();
  });
});
