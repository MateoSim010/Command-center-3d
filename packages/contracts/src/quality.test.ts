import { describe, expect, it } from 'vitest';
import { assessMergeRisk, assessRequestRisk, type MergeRiskInput } from './quality.js';

const file = (path: string, status = 'M', additions = 1, deletions = 0) => ({
  path,
  status,
  additions,
  deletions,
});
const approved: MergeRiskInput['review'] = { status: 'done', verdict: 'approve', findings: [] };
const merge = (over: Partial<MergeRiskInput>) =>
  assessMergeRisk({
    files: [file('src/app.ts')],
    truncated: false,
    checks: [{ name: 'test', outcome: 'passed', stale: false }],
    review: approved,
    ...over,
  });
const codes = (r: ReturnType<typeof merge>) => r.reasons.map((x) => x.code);

describe('assessMergeRisk', () => {
  it('a small, tested, approved change is medium: it still changes your branch', () => {
    const r = merge({});
    expect(r.level).toBe('medium');
    expect(codes(r)).toEqual(['changes_your_branch']);
  });

  it('no check on the final version and no finished review are reasons, not blockers', () => {
    const r = merge({ checks: [{ name: 'test', outcome: 'passed', stale: true }], review: null });
    expect(r.level).toBe('medium');
    expect(codes(r)).toEqual(['changes_your_branch', 'no_checks', 'review_pending']);
  });

  it('failing checks, deletions, dependencies and large diffs are high', () => {
    expect(merge({ checks: [{ name: 'test', outcome: 'failed', stale: false }] }).level).toBe(
      'high',
    );
    expect(merge({ checks: [{ name: 'test', outcome: 'timeout', stale: false }] }).level).toBe(
      'high',
    );
    expect(codes(merge({ files: [file('old.ts', 'D', 0, 9)] }))).toContain('deletes_files');
    expect(codes(merge({ files: [file('package.json')] }))).toContain('dependency_files');
    expect(codes(merge({ files: [file('apps/web/pnpm-lock.yaml')] }))).toContain(
      'dependency_files',
    );
    expect(codes(merge({ files: [file('db/migrations/0001.sql')] }))).toContain('runtime_files');
    expect(codes(merge({ files: [file('src/auth/session.ts')] }))).toContain('security_files');
    expect(codes(merge({ files: [file('a.ts', 'M', 400, 200)] }))).toContain('many_changes');
    expect(codes(merge({ truncated: true }))).toContain('diff_truncated');
  });

  it('CI pipelines and Git hooks are critical', () => {
    const r = merge({ files: [file('.github/workflows/ci.yml')] });
    expect(r.level).toBe('critical');
    expect(r.reasons.find((x) => x.code === 'automation_files')?.detail).toBe(
      '.github/workflows/ci.yml',
    );
    expect(merge({ files: [file('.husky/pre-commit')] }).level).toBe('critical');
  });

  it('the review raises the risk when it finds problems', () => {
    expect(
      merge({ review: { status: 'done', verdict: 'request_changes', findings: [] } }).level,
    ).toBe('high');
    expect(merge({ review: { status: 'done', verdict: 'reject', findings: [] } }).level).toBe(
      'high',
    );
    const critical = merge({
      review: { status: 'done', verdict: 'approve', findings: [{ severity: 'critical' }] },
    });
    expect(critical.level).toBe('critical');
    expect(codes(merge({ review: { status: 'failed', verdict: null, findings: [] } }))).toContain(
      'review_pending',
    );
  });

  it('lists at most three files in a reason', () => {
    const r = merge({ files: ['a', 'b', 'c', 'd', 'e'].map((n) => file(`${n}.ts`, 'D')) });
    expect(r.reasons.find((x) => x.code === 'deletes_files')?.detail).toBe('a.ts, b.ts, c.ts +2');
  });
});

describe('assessRequestRisk', () => {
  it('pushing is high, switching low, the rest medium', () => {
    expect(assessRequestRisk('git.push').level).toBe('high');
    expect(assessRequestRisk('git.switch').level).toBe('low');
    expect(assessRequestRisk('git.commit').level).toBe('medium');
    expect(assessRequestRisk('git.pull').level).toBe('medium');
    expect(assessRequestRisk('task.run').level).toBe('medium');
  });
});
