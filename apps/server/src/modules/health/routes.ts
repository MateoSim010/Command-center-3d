import type { HealthResponse } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';

export interface HealthRoutesOptions {
  pingDatabase: () => Promise<void>;
  version: string;
  /** Upper bound for the database check so a hung connection cannot hang the endpoint. */
  timeoutMs?: number;
}

export const healthRoutes: FastifyPluginCallback<HealthRoutesOptions> = (app, opts, done) => {
  const timeoutMs = opts.timeoutMs ?? 2000;

  app.get('/api/health', async (request, reply) => {
    const started = performance.now();
    let database: HealthResponse['components']['database'];
    try {
      await withTimeout(opts.pingDatabase(), timeoutMs);
      database = { status: 'ok', latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      request.log.warn({ err: error }, 'database health check failed');
      database = {
        status: 'error',
        latencyMs: null,
        message: error instanceof TimeoutError ? 'timed out' : 'unreachable',
      };
    }

    const body: HealthResponse = {
      status: database.status === 'ok' ? 'ok' : 'degraded',
      version: opts.version,
      checkedAt: new Date().toISOString(),
      components: { api: { status: 'ok' }, database },
    };
    return reply.status(body.status === 'ok' ? 200 : 503).send(body);
  });

  done();
};

class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
