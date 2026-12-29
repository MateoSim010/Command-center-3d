import { describe, expect, it } from 'vitest';
import { parseTable, summarizeTable, toNumber } from '../src/modules/agents/table.js';
import { describeTasks } from '../src/modules/tasks/work.js';

describe('table summaries for the Data analyst (M55)', () => {
  it('reads commas, semicolons and tabs, with quoted cells', () => {
    expect(parseTable('a,b\n1,"x, y"\n2,"say ""hi"""\n')).toEqual([
      ['a', 'b'],
      ['1', 'x, y'],
      ['2', 'say "hi"'],
    ]);
    expect(parseTable('a;b\r\n1;2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseTable('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('understands Dutch and English numbers, currency and percentages', () => {
    expect(toNumber('1.234,50')).toBe(1234.5);
    expect(toNumber('1,234.50')).toBe(1234.5);
    expect(toNumber('€ 12')).toBe(12);
    expect(toNumber('45%')).toBe(45);
    expect(toNumber('-3')).toBe(-3);
    expect(toNumber('n/a')).toBeNull();
    expect(toNumber('')).toBeNull();
  });

  it('counts columns exactly and totals per group', () => {
    const csv = [
      'month;team;hours;note',
      'jan;north;10,5;ok',
      'jan;south;4;',
      'feb;north;6;ok',
      'feb;north;1,5;late',
    ].join('\n');
    const out = summarizeTable(csv, { groupBy: 'team' });
    expect(out).toContain('4 rows, 4 columns.');
    expect(out).toContain('- hours (number): sum 22, mean 5.5, min 1.5, max 10.5');
    expect(out).toContain(
      '- note (text): 2 different values, 1 empty; most common: "ok" ×2, "late" ×1',
    );
    expect(out).toContain('Per team (2 groups):');
    expect(out).toContain('- north: 3 rows; hours 18');
    expect(out).toContain('- south: 1 rows; hours 4');
    expect(() => summarizeTable(csv, { groupBy: 'nope' })).toThrow('No column "nope"');
    expect(summarizeTable('only,a,header')).toBe('The table has no rows below its header.');
  });
});

describe('tasks as text for the Personal assistant (M55)', () => {
  it('lists status, priority, project and age', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    const text = describeTasks(
      [
        {
          id: '00000000-0000-4000-8000-000000000001',
          kind: 'plan',
          title: 'Prepare the launch',
          description: 'Prepare the launch',
          projectId: null,
          projectName: 'Relaunch',
          agents: ['Researcher'],
          priority: 'high',
          status: 'waiting_for_approval',
          planId: null,
          runId: null,
          result: null,
          error: null,
          costUsd: 0,
          attempt: 1,
          maxAttempts: 3,
          earlierRuns: [],
          budgetUsd: 5,
          timeoutMin: 120,
          endedBy: null,
          scheduleId: null,
          startedAt: null,
          notBefore: null,
          createdAt: '2026-12-23T10:00:00Z',
          updatedAt: '2026-12-23T10:00:00Z',
          finishedAt: null,
        },
      ],
      now,
    );
    expect(text).toBe(
      '- Prepare the launch · waiting for approval · priority high · Relaunch · 2 days ago',
    );
    expect(describeTasks([], now)).toBe('No tasks.');
  });
});
