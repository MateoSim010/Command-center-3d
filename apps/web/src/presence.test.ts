import { describe, expect, it } from 'vitest';
import { AFTERGLOW_MS, nextChange, orbStateFor } from './presence.js';

const none = { listening: 0, thinking: 0, speaking: 0 };
const now = Date.parse('2026-12-23T12:00:00Z');
const ago = (ms: number) => new Date(now - ms).toISOString();

describe('orb state', () => {
  it('is idle with nothing going on', () => {
    expect(orbStateFor({ flags: none, runs: [], now })).toBe('idle');
    expect(orbStateFor({ flags: none, runs: undefined, now })).toBe('idle');
  });

  it('puts the owner first: listening, then speaking, then thinking', () => {
    const runs = [{ status: 'running' as const, finishedAt: null }];
    expect(orbStateFor({ flags: { ...none, listening: 1, speaking: 1 }, runs, now })).toBe(
      'listening',
    );
    expect(orbStateFor({ flags: { ...none, speaking: 1, thinking: 1 }, runs, now })).toBe(
      'speaking',
    );
    expect(orbStateFor({ flags: { ...none, thinking: 2 }, runs, now })).toBe('thinking');
    expect(orbStateFor({ flags: none, runs, now })).toBe('executing');
  });

  it('shows a run that just finished for a moment', () => {
    const done = [{ status: 'succeeded' as const, finishedAt: ago(1000) }];
    expect(orbStateFor({ flags: none, runs: done, now })).toBe('completed');
    const old = [{ status: 'succeeded' as const, finishedAt: ago(AFTERGLOW_MS + 1) }];
    expect(orbStateFor({ flags: none, runs: old, now })).toBe('idle');
    // A failure outranks other work; a success does not.
    const failed = [
      { status: 'failed' as const, finishedAt: ago(500) },
      { status: 'running' as const, finishedAt: null },
    ];
    expect(orbStateFor({ flags: none, runs: failed, now })).toBe('error');
    const mixed = [
      { status: 'succeeded' as const, finishedAt: ago(500) },
      { status: 'running' as const, finishedAt: null },
    ];
    expect(orbStateFor({ flags: none, runs: mixed, now })).toBe('executing');
  });

  it('shows what waits for the owner above other work, below a fresh failure', () => {
    const running = [{ status: 'running' as const, finishedAt: null }];
    expect(orbStateFor({ flags: none, runs: running, now, waiting: 1 })).toBe('waiting');
    expect(orbStateFor({ flags: none, runs: [], now, waiting: 2 })).toBe('waiting');
    const failed = [{ status: 'failed' as const, finishedAt: ago(500) }];
    expect(orbStateFor({ flags: none, runs: failed, now, waiting: 1 })).toBe('error');
    expect(orbStateFor({ flags: { ...none, thinking: 1 }, runs: [], now, waiting: 1 })).toBe(
      'thinking',
    );
    expect(orbStateFor({ flags: none, runs: running, now, waiting: 0 })).toBe('executing');
  });

  it('knows when an afterglow ends', () => {
    const runs = [
      { status: 'succeeded' as const, finishedAt: ago(1000) },
      { status: 'failed' as const, finishedAt: ago(4000) },
    ];
    expect(nextChange(runs, now)).toBe(AFTERGLOW_MS - 4000);
    expect(nextChange([], now)).toBeNull();
  });
});
