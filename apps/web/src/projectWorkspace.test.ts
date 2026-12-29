import { DEFAULT_WORKSPACE, type Workspace } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { arrange, change, move, normalize, steady } from './projectWorkspace.js';

const ids = (w: { id: string }[]) => w.map((p) => p.id);

describe('workspace rules', () => {
  it('fills in panels a stored arrangement lacks, at the end', () => {
    const w = normalize({
      panels: [{ id: 'settings', size: 'full', pinned: false, hidden: false }],
      adaptive: false,
    });
    expect(ids(w.panels)[0]).toBe('settings');
    expect(w.panels).toHaveLength(DEFAULT_WORKSPACE.panels.length);
    expect(normalize(null)).toEqual(DEFAULT_WORKSPACE);
  });

  it('moves busy unpinned panels up, keeps pins and the owner order otherwise', () => {
    const w = normalize(null);
    const order = ids(arrange(w, { decisions: 'needs', runs: 'active', chats: 'empty' }));
    expect(order).toEqual([
      'overview',
      'decisions',
      'runs',
      'research',
      'results',
      'resources',
      'settings',
      'chats',
    ]);
    expect(ids(arrange({ ...w, adaptive: false }, { decisions: 'needs' }))).toEqual(ids(w.panels));
  });

  it('never moves a pinned panel and leaves out hidden ones', () => {
    let w: Workspace = change(normalize(null), 'settings', { pinned: true });
    w = change(w, 'research', { hidden: true });
    const order = ids(arrange(w, { settings: 'empty', runs: 'needs' }));
    expect(order.slice(0, 2)).toEqual(['overview', 'settings']);
    expect(order).not.toContain('research');
  });

  it('moves a panel within the owner order and stops at the ends', () => {
    const w = normalize(null);
    expect(ids(move(w, 'chats', -1).panels).slice(0, 2)).toEqual(['chats', 'overview']);
    expect(move(w, 'overview', -1)).toBe(w);
    expect(move(w, 'settings', 1)).toBe(w);
  });

  it('holds the shown order while the owner works in it', () => {
    expect(steady(['a', 'b'] as never, ['b', 'a'] as never, true)).toEqual(['a', 'b']);
    expect(steady(['a', 'b'] as never, ['b', 'a'] as never, false)).toEqual(['b', 'a']);
    // A panel shown or hidden by the owner changes the order at once.
    expect(steady(['a', 'b'] as never, ['b'] as never, true)).toEqual(['b']);
  });
});
