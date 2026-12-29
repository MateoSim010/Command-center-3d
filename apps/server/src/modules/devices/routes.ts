import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { AgentHub } from './hub.js';
import type { DevicesService } from './service.js';

const RAW_TYPES: Record<string, string> = {
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  stl: 'model/stl',
  obj: 'model/obj',
};

const deviceParams = z.object({ id: z.uuid() });

export const deviceRoutes: FastifyPluginCallback<{
  devices: DevicesService;
  hub: AgentHub;
  pairRateLimit: { max: number; timeWindowMs: number };
}> = (app, opts, done) => {
  const { devices, hub } = opts;

  app.post('/api/v1/devices/pairing-codes', async (request, reply) => {
    const user = requireUser(request);
    return reply.status(201).send(await devices.createPairingCode(user.id));
  });

  // Called by the agent with a one-time code; no session. Rate-limited against guessing.
  app.post(
    '/api/v1/devices/pair',
    {
      config: {
        rateLimit: { max: opts.pairRateLimit.max, timeWindow: opts.pairRateLimit.timeWindowMs },
      },
    },
    async (request, reply) => reply.status(201).send(await devices.pair(request.body)),
  );

  app.get('/api/v1/devices', async (request) => {
    const user = requireUser(request);
    return { devices: await devices.list(user.id) };
  });

  app.delete('/api/v1/devices/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = deviceParams.parse(request.params);
    await devices.remove(user.id, id);
    return reply.status(204).send();
  });

  app.get('/api/v1/devices/:id/files', async (request) => {
    const user = requireUser(request);
    const { id } = deviceParams.parse(request.params);
    return devices.listFiles(user.id, id, request.query);
  });

  app.get('/api/v1/devices/:id/file', async (request) => {
    const user = requireUser(request);
    const { id } = deviceParams.parse(request.params);
    return devices.readFile(user.id, id, request.query);
  });

  /**
   * A file's bytes (M44: 3D models). Served only as a download-safe type: known model types,
   * otherwise application/octet-stream; never sniffed, and sandboxed if opened on its own.
   */
  app.get('/api/v1/devices/:id/file/raw', async (request, reply) => {
    const user = requireUser(request);
    const { id } = deviceParams.parse(request.params);
    const file = await devices.readBinary(user.id, id, request.query);
    const name = file.path.split('/').pop() ?? 'file';
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
    return reply
      .header('content-type', RAW_TYPES[ext] ?? 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cache-control', 'private, no-store')
      .header(
        'content-disposition',
        `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      )
      .send(file.bytes);
  });

  // The agent's connection. Authenticated by the token in its first frame, not by a cookie.
  app.get('/api/v1/agent/connect', { websocket: true }, (socket) => hub.accept(socket));

  done();
};
