import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccApiError, createAccClient } from './index.js';

const TOKEN = 'acc_pat_test';
const ID = '00000000-0000-4000-8000-000000000001';
const NOW = '2026-01-01T12:00:00.000Z';

const TASK = {
  id: ID,
  kind: 'run',
  title: 'T',
  description: 'D',
  projectId: null,
  projectName: null,
  agents: [],
  priority: 'normal',
  status: 'running',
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
  createdAt: NOW,
  updatedAt: NOW,
  finishedAt: null,
};

/** A client whose requests get these answers in turn; the last one repeats. */
function client(...answers: Response[]) {
  const doFetch = vi.fn<typeof fetch>(() =>
    Promise.resolve((answers.length > 1 ? answers.shift()! : answers[0]!).clone()),
  );
  const acc = createAccClient({ baseUrl: 'http://acc.test/', token: TOKEN, fetch: doFetch });
  return { acc, doFetch };
}
const json = (body: unknown, status = 200) => Response.json(body, { status });

afterEach(() => vi.useRealTimers());

describe('createAccClient', () => {
  it('refuses something that is not a personal access token', () => {
    expect(() => createAccClient({ baseUrl: 'http://acc.test', token: 'sk-wrong' })).toThrow(
      /acc_pat_/,
    );
  });

  it('signs in with the token and leaves out a doubled slash', async () => {
    const { acc, doFetch } = client(json({ projects: [] }));
    expect(await acc.projects.list()).toEqual([]);
    const [url, init] = doFetch.mock.calls[0]!;
    expect(url).toBe('http://acc.test/api/v1/projects');
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      'x-acc-request': '1',
    });
  });

  it('turns an API error into AccApiError with its code', async () => {
    const { acc } = client(json({ error: { code: 'token_scope', message: 'Only read' } }, 403));
    const error = await acc.projects.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccApiError);
    expect(error).toMatchObject({ status: 403, code: 'token_scope', message: 'Only read' });
  });

  it('handles an error that is not JSON', async () => {
    const { acc } = client(new Response('<h1>Bad gateway</h1>', { status: 502 }));
    await expect(acc.projects.list()).rejects.toMatchObject({ status: 502, code: 'http_error' });
  });

  it('refuses an answer that does not match the contract', async () => {
    const { acc } = client(json({ projects: [{ id: 'not-a-uuid' }] }));
    await expect(acc.projects.list()).rejects.toMatchObject({ name: 'ZodError' });
  });
});

describe('runs.wait', () => {
  const run = (status: string) =>
    json({
      run: {
        id: ID,
        agentId: null,
        agentName: 'Researcher',
        projectId: null,
        projectName: null,
        task: 'T',
        status,
        model: null,
        modelReason: null,
        steps: 1,
        maxSteps: 10,
        costUsd: 0,
        budgetUsd: 1,
        inputTokens: 0,
        outputTokens: 0,
        result: null,
        error: null,
        workspace: null,
        feedback: null,
        selfChange: null,
        retryable: false,
        createdAt: NOW,
        finishedAt: null,
      },
      events: [],
      review: null,
    });

  it('looks again until the run has finished', async () => {
    const { acc, doFetch } = client(run('running'), run('running'), run('succeeded'));
    const done = await acc.runs.wait(ID, { intervalMs: 1 });
    expect(done.run.status).toBe('succeeded');
    expect(doFetch).toHaveBeenCalledTimes(3);
  });

  it('gives up after the time limit', async () => {
    vi.useFakeTimers();
    const { acc } = client(run('running'));
    const waiting = expect(
      acc.runs.wait(ID, { timeoutMs: 5000, intervalMs: 1000 }),
    ).rejects.toMatchObject({ status: 408, code: 'timeout' });
    await vi.advanceTimersByTimeAsync(7000);
    await waiting;
  });
});

describe('tasks', () => {
  it('passes the filters on and unpacks the list', async () => {
    const { acc, doFetch } = client(json({ tasks: [TASK] }));
    expect(await acc.tasks.list({ active: 'true', limit: 5 })).toHaveLength(1);
    expect(doFetch.mock.calls[0]![0]).toBe('http://acc.test/api/v1/tasks?active=true&limit=5');
    await acc.tasks.list();
    expect(doFetch.mock.calls[1]![0]).toBe('http://acc.test/api/v1/tasks');
  });

  it('creates, reads, cancels and retries a task', async () => {
    const detail = { task: TASK, events: [] };
    const { acc, doFetch } = client(
      json({ task: TASK }, 201),
      json(detail),
      json(detail),
      json({ task: TASK }, 201),
    );
    const input = { projectId: ID, description: 'D' };
    expect((await acc.tasks.create(input)).id).toBe(ID);
    expect((await acc.tasks.get(ID)).events).toEqual([]);
    expect((await acc.tasks.cancel(ID)).task.id).toBe(ID);
    expect((await acc.tasks.retry(ID)).id).toBe(ID);
    expect(doFetch.mock.calls.map(([url, init]) => [init?.method, url, init?.body])).toEqual([
      ['POST', 'http://acc.test/api/v1/tasks', JSON.stringify(input)],
      ['GET', `http://acc.test/api/v1/tasks/${ID}`, undefined],
      ['POST', `http://acc.test/api/v1/tasks/${ID}/cancel`, undefined],
      ['POST', `http://acc.test/api/v1/tasks/${ID}/retry`, '{}'],
    ]);
  });
});
