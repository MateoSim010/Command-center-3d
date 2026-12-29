import type { FastifyPluginCallback } from 'fastify';
import type { VoiceHub } from './hub.js';

export const voiceRoutes: FastifyPluginCallback<{ hub: VoiceHub }> = (app, opts, done) => {
  // A voice satellite's connection. Authenticated by the token in its first frame, not a cookie.
  app.get('/api/v1/voice/connect', { websocket: true }, (socket) => opts.hub.accept(socket));
  done();
};
