import { parseChangeBlock, selfChangeDecision } from '@acc/contracts';
import { describe, expect, it } from 'vitest';
import { selfChangeTask } from '../src/modules/self/service.js';

/** M53: when a change to the Command Center itself may merge by the owner's rule. */

const file = (path: string, additions = 5, deletions = 0, status = 'M') => ({
  path,
  status,
  additions,
  deletions,
});
const green = [{ name: 'check', outcome: 'passed' as const, stale: false }];
const base = {
  autoMerge: true,
  check: 'check',
  runSucceeded: true,
  files: [file('apps/web/src/pages/HomePage.tsx')],
  checks: green,
  riskLevel: 'low',
};

describe('self-change rule', () => {
  it('merges a small change with a green check', () => {
    expect(selfChangeDecision(base)).toEqual({ auto: true, reasons: [] });
    expect(selfChangeDecision({ ...base, riskLevel: 'medium' }).auto).toBe(true);
  });

  it('says every reason a change waits for the owner', () => {
    expect(
      selfChangeDecision({
        ...base,
        autoMerge: false,
        runSucceeded: false,
        files: [
          ...Array.from({ length: 6 }, (_, i) => file(`docs/${i}.md`, 30)),
          file('packages/db/src/schema/users.ts'),
          file('old.md', 0, 3, 'D'),
        ],
        checks: [{ name: 'check', outcome: 'failed', stale: false }],
        riskLevel: 'high',
      }).reasons,
    ).toEqual([
      'auto_merge_off',
      'run_not_succeeded',
      'check_failed',
      'too_many_files',
      'too_many_lines',
      'sensitive_file',
      'deleted_file',
      'risky',
    ]);
  });

  it('needs the chosen check to have passed after the last edit', () => {
    expect(selfChangeDecision({ ...base, check: null }).reasons).toEqual(['no_check']);
    expect(selfChangeDecision({ ...base, checks: [] }).reasons).toEqual(['check_not_run']);
    expect(
      selfChangeDecision({ ...base, checks: [{ name: 'check', outcome: 'passed', stale: true }] })
        .reasons,
    ).toEqual(['check_stale']);
    expect(
      selfChangeDecision({ ...base, checks: [{ name: 'lint', outcome: 'passed', stale: false }] })
        .reasons,
    ).toEqual(['check_not_run']);
  });

  it('treats sensitive paths and binary files as large', () => {
    for (const p of [
      'package.json',
      'apps/web/package.json',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
      'apps/server/src/modules/auth/routes.ts',
      'apps/server/src/modules/self/service.ts',
      'apps/agent/src/pc.ts',
      '.env.example',
      'CLAUDE.md',
    ]) {
      expect(selfChangeDecision({ ...base, files: [file(p)] }).reasons, p).toEqual([
        'sensitive_file',
      ]);
    }
    expect(
      selfChangeDecision({
        ...base,
        files: [{ path: 'logo.png', status: 'A', additions: null, deletions: null }],
      }).reasons,
    ).toEqual(['too_many_lines']);
  });

  it('reads change blocks and names the commit after the change', () => {
    expect(parseChangeBlock('{"request":"Make the orb bigger","title":"Bigger orb"}')).toEqual({
      request: 'Make the orb bigger',
      title: 'Bigger orb',
    });
    expect(parseChangeBlock('{"title":"x"}')).toBeNull();
    expect(parseChangeBlock('nope')).toBeNull();
    const task = selfChangeTask('Bigger orb', 'Make the orb bigger', 'check');
    expect(task.split('\n')[0]).toBe('Bigger orb');
    expect(task).toContain('Run the check "check"');
  });
});
