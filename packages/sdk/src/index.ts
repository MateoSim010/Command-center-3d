import type {
  createProjectRequestSchema,
  CreateTaskRequest,
  RetryTaskRequest,
  startRunRequestSchema,
  TaskStatus,
} from '@acc/contracts';
import {
  type AgentRun,
  API_TOKEN_PREFIX,
  CSRF_HEADER,
  apiErrorSchema,
  healthResponseSchema,
  listAgentsResponseSchema,
  listDecisionsResponseSchema,
  listProjectsResponseSchema,
  listRunsResponseSchema,
  listTasksResponseSchema,
  projectResponseSchema,
  runDetailResponseSchema,
  runResponseSchema,
  systemHealthResponseSchema,
  taskDetailResponseSchema,
  taskResponseSchema,
} from '@acc/contracts';
import type { z } from 'zod';

/**
 * Typed client for the AI Command Center API (Phase 6 · M40, TDR 0046).
 *
 *   const acc = createAccClient({ baseUrl: 'http://localhost:3000', token: 'acc_pat_…' });
 *   const projects = await acc.projects.list();
 *
 * Every answer is checked against the same contracts the app uses, so a mismatch fails loudly
 * instead of passing wrong data on.
 */

export class AccApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AccApiError';
  }
}

export interface AccClientOptions {
  /** Where the Command Center runs, e.g. http://localhost:3000 or https://acc.example.org. */
  baseUrl: string;
  /** A personal access token from Settings → API tokens. */
  token: string;
  /** For tests or other runtimes. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

const FINISHED = new Set<AgentRun['status']>(['succeeded', 'failed', 'stopped', 'interrupted']);

export function createAccClient(options: AccClientOptions) {
  if (!options.token.startsWith(API_TOKEN_PREFIX)) {
    throw new Error(
      `A token starts with ${API_TOKEN_PREFIX}; create one under Settings → API tokens`,
    );
  }
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? fetch;

  async function request<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.infer<S>> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        [CSRF_HEADER]: '1',
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const json: unknown = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const err = apiErrorSchema.safeParse(json);
      throw err.success
        ? new AccApiError(res.status, err.data.error.code, err.data.error.message)
        : new AccApiError(res.status, 'http_error', `HTTP ${res.status}`);
    }
    return schema.parse(json);
  }

  const runs = {
    list: async () => (await request('GET', '/api/v1/runs', listRunsResponseSchema)).runs,
    get: (id: string) => request('GET', `/api/v1/runs/${id}`, runDetailResponseSchema),
    /** Waits until the run has finished, looking every `intervalMs`. */
    async wait(id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}) {
      const until = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
      for (;;) {
        const detail = await runs.get(id);
        if (FINISHED.has(detail.run.status)) return detail;
        if (Date.now() > until)
          throw new AccApiError(408, 'timeout', 'The run did not finish in time');
        await new Promise((r) => setTimeout(r, opts.intervalMs ?? 2000));
      }
    },
  };

  return {
    health: () => request('GET', '/api/health', healthResponseSchema),
    system: {
      health: () => request('GET', '/api/v1/system/health', systemHealthResponseSchema),
    },
    projects: {
      list: async () =>
        (await request('GET', '/api/v1/projects', listProjectsResponseSchema)).projects,
      get: async (id: string) =>
        (await request('GET', `/api/v1/projects/${id}`, projectResponseSchema)).project,
      create: async (input: z.input<typeof createProjectRequestSchema>) =>
        (await request('POST', '/api/v1/projects', projectResponseSchema, input)).project,
    },
    decisions: {
      list: async (projectId: string) =>
        (
          await request(
            'GET',
            `/api/v1/projects/${projectId}/decisions`,
            listDecisionsResponseSchema,
          )
        ).decisions,
    },
    agents: {
      list: async () => (await request('GET', '/api/v1/agents', listAgentsResponseSchema)).agents,
      /** Starts a run (needs a write token). The run's own limits and approvals still apply. */
      run: async (agentId: string, input: z.input<typeof startRunRequestSchema>) =>
        (await request('POST', `/api/v1/agents/${agentId}/runs`, runResponseSchema, input)).run,
    },
    runs,
    tasks: {
      /** For example `{ active: 'true' }` for what is not done yet. */
      list: async (
        query: { status?: TaskStatus; active?: 'true' | 'false'; limit?: number } = {},
      ) => {
        const params = new URLSearchParams();
        if (query.status) params.set('status', query.status);
        if (query.active) params.set('active', query.active);
        if (query.limit !== undefined) params.set('limit', String(query.limit));
        const search = params.size > 0 ? `?${params.toString()}` : '';
        return (await request('GET', `/api/v1/tasks${search}`, listTasksResponseSchema)).tasks;
      },
      /** A task with its history. */
      get: (id: string) => request('GET', `/api/v1/tasks/${id}`, taskDetailResponseSchema),
      /**
       * Gives an agent a task, or without `agentId` asks for a plan (needs a write token). The
       * budget, the time limit and your approvals apply as they do in the app.
       */
      create: async (input: CreateTaskRequest) =>
        (await request('POST', '/api/v1/tasks', taskResponseSchema, input)).task,
      cancel: (id: string) =>
        request('POST', `/api/v1/tasks/${id}/cancel`, taskDetailResponseSchema),
      /** Starts a failed or cancelled task again, by the same or another agent. */
      retry: async (id: string, input: RetryTaskRequest = {}) =>
        (await request('POST', `/api/v1/tasks/${id}/retry`, taskResponseSchema, input)).task,
    },
  };
}

export type AccClient = ReturnType<typeof createAccClient>;
