import type { User } from '@acc/contracts';
import type { FastifyRequest } from 'fastify';
import { unauthorized } from '../../http/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the session hook when a valid session cookie is present. */
    user: User | null;
  }
}

/** Returns the signed-in user or throws 401. Call at the top of every protected handler. */
export function requireUser(request: FastifyRequest): User {
  if (!request.user) throw unauthorized();
  return request.user;
}
