import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AuthService } from './service.js';

export const SESSION_COOKIE = 'acc_session';

export interface CookieOptions {
  secureCookies: boolean;
}

export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
  opts: CookieOptions,
): void {
  void reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: opts.secureCookies,
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply, opts: CookieOptions): void {
  void reply.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: opts.secureCookies,
    path: '/',
  });
}

/**
 * Resolves the session cookie to `request.user` for every route. Registered on the root
 * instance (not inside a plugin) so the hook is not encapsulated to one module.
 */
export function registerSessionHook(
  app: FastifyInstance,
  auth: AuthService,
  opts: CookieOptions,
): void {
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/v1/')) return;
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;
    const session = await auth.validate(token);
    if (!session) {
      clearSessionCookie(reply, opts);
      return;
    }
    request.user = session.user;
    if (session.renewedExpiresAt) setSessionCookie(reply, token, session.renewedExpiresAt, opts);
  });
}
