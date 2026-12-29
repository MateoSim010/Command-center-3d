import type { FastifyPluginCallback } from 'fastify';
import { requireUser } from '../auth/guard.js';
import type { LiveHub } from './hub.js';

const HEARTBEAT_MS = 25_000;

/** GET /api/v1/live: a server-sent event stream of what changed in the owner's work. */
export const liveRoutes: FastifyPluginCallback<{ live: LiveHub }> = (app, opts, done) => {
  // Open streams would keep the server from stopping: end them first.
  const open = new Set<() => void>();
  app.addHook('preClose', (finish) => {
    for (const end of open) end();
    finish();
  });

  app.get('/api/v1/live', async (request, reply) => {
    const user = requireUser(request);
    await opts.live.ready().catch(() => undefined);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const write = (text: string) => {
      if (!reply.raw.writableEnded) reply.raw.write(text);
    };
    // Reconnect after 3 s if the connection drops; tell the screen it is live.
    write('retry: 3000\nevent: ready\ndata: {}\n\n');
    const stop = opts.live.subscribe(user.id, (events) =>
      write(`event: change\ndata: ${JSON.stringify(events)}\n\n`),
    );
    const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
    const end = () => {
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    open.add(end);
    reply.raw.on('close', () => {
      clearInterval(heartbeat);
      stop();
      open.delete(end);
    });
  });
  done();
};
