import { describe, expect, it } from 'vitest';
import type { AgentRun, RunWorkspace } from './agents.js';
import { taskStatusFromPlan, taskStatusFromRun, taskTitle } from './tasks.js';

const workspace = (over: Partial<RunWorkspace>): RunWorkspace => ({
  repositoryId: null,
  repositoryLabel: null,
  branch: 'acc/1',
  base: 'abc',
  state: 'review',
  changes: null,
  approvalId: null,
  approvalStatus: 'pending',
  approvalError: null,
  ...over,
});
const run = (over: Partial<Pick<AgentRun, 'status' | 'workspace' | 'selfChange'>>) => ({
  status: 'succeeded' as const,
  workspace: null,
  selfChange: null,
  retryable: false,
  ...over,
});

describe('task status from a run (M54)', () => {
  it('follows the run', () => {
    expect(taskStatusFromRun(run({ status: 'running' }))).toBe('running');
    expect(taskStatusFromRun(run({}))).toBe('completed');
    expect(taskStatusFromRun(run({ status: 'failed' }))).toBe('failed');
    expect(taskStatusFromRun(run({ status: 'interrupted' }))).toBe('failed');
    expect(taskStatusFromRun(run({ status: 'stopped' }))).toBe('cancelled');
  });

  it('waits for the owner while changes wait for a merge', () => {
    expect(taskStatusFromRun(run({ workspace: workspace({}) }))).toBe('waiting_for_approval');
    expect(taskStatusFromRun(run({ workspace: workspace({ approvalStatus: 'running' }) }))).toBe(
      'review',
    );
    expect(taskStatusFromRun(run({ workspace: workspace({ approvalStatus: 'succeeded' }) }))).toBe(
      'completed',
    );
    expect(taskStatusFromRun(run({ workspace: workspace({ approvalStatus: 'rejected' }) }))).toBe(
      'cancelled',
    );
    expect(taskStatusFromRun(run({ workspace: workspace({ approvalStatus: 'failed' }) }))).toBe(
      'failed',
    );
    // A run still working in its worktree is running, whatever its status says.
    expect(taskStatusFromRun(run({ workspace: workspace({ state: 'active' }) }))).toBe('running');
  });

  it('a change to the Command Center is checked against the rule before it waits for the owner', () => {
    const ws = workspace({});
    expect(taskStatusFromRun(run({ workspace: ws, selfChange: { decision: null } }))).toBe(
      'review',
    );
    expect(
      taskStatusFromRun(
        run({
          workspace: ws,
          selfChange: { decision: { auto: false, reasons: ['auto_merge_off'] } },
        }),
      ),
    ).toBe('waiting_for_approval');
  });
});

describe('task status from a plan (M54)', () => {
  it('maps the plan and its steps', () => {
    expect(taskStatusFromPlan('planning', [])).toBe('planning');
    expect(taskStatusFromPlan('draft', ['waiting'])).toBe('waiting_for_approval');
    expect(taskStatusFromPlan('running', ['waiting', 'waiting'])).toBe('assigned');
    expect(taskStatusFromPlan('running', ['running', 'waiting'])).toBe('running');
    expect(taskStatusFromPlan('running', ['succeeded', 'waiting'])).toBe('running');
    expect(taskStatusFromPlan('running', ['review', 'waiting'])).toBe('waiting_for_approval');
    // A running step wins over one that waits: the work goes on.
    expect(taskStatusFromPlan('running', ['review', 'running'])).toBe('running');
    expect(taskStatusFromPlan('succeeded', ['succeeded'])).toBe('completed');
    expect(taskStatusFromPlan('failed', ['failed'])).toBe('failed');
    expect(taskStatusFromPlan('canceled', ['canceled'])).toBe('cancelled');
  });
});

describe('task title', () => {
  it('is the first line, cut', () => {
    expect(taskTitle('  Compare hosting\nwith details')).toBe('Compare hosting');
    expect(taskTitle('x'.repeat(200))).toHaveLength(118);
    expect(taskTitle('   ')).toBe('Task');
  });
});
