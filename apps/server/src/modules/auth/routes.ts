import type { AuthStatusResponse, AuthUserResponse } from '@acc/contracts';
import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { requireUser } from './guard.js';
import type { AuthService, RequestContext } from './service.js';
import { clearSessionCookie, SESSION_COOKIE, setSessionCookie } from './session.js';

export interface AuthRoutesOptions {
  auth: AuthService;
  secureCookies: boolean;
  rateLimit: { max: number; timeWindowMs: number };
}

export const authRoutes: FastifyPluginCallback<AuthRoutesOptions> = (app, opts, done) => {
  const { auth } = opts;
  const limited = {
    config: { rateLimit: { max: opts.rateLimit.max, timeWindow: opts.rateLimit.timeWindowMs } },
  };

  app.get('/api/v1/auth/status', async (request): Promise<AuthStatusResponse> => {
    return { setupRequired: await auth.setupRequired(), user: request.user };
  });

  app.post('/api/v1/auth/register', limited, async (request, reply): Promise<AuthUserResponse> => {
    const session = await auth.register(request.body, context(request));
    setSessionCookie(reply, session.token, session.expiresAt, opts);
    void reply.status(201);
    return { user: session.user };
  });

  app.post('/api/v1/auth/login', limited, async (request, reply): Promise<AuthUserResponse> => {
    const session = await auth.login(request.body, context(request));
    setSessionCookie(reply, session.token, session.expiresAt, opts);
    return { user: session.user };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const user = requireUser(request);
    const token = request.cookies[SESSION_COOKIE];
    if (token) await auth.logout(token, user.id);
    clearSessionCookie(reply, opts);
    return reply.status(204).send();
  });

  app.get('/api/v1/auth/me', (request, reply) => {
    const body: AuthUserResponse = { user: requireUser(request) };
    return reply.send(body);
  });

  done();
};

function context(request: FastifyRequest): RequestContext {
  return { ip: request.ip || null, userAgent: request.headers['user-agent'] ?? null };
}
