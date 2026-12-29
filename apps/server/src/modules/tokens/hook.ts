import { API_TOKEN_PREFIX, type ApiTokenScope, WEBHOOK_PATH_PREFIX } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { TokenService } from './service.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when the request was signed in with a personal access token, not a session. */
    apiToken: { id: string; scope: ApiTokenScope } | null;
  }
}

/**
 * What a token can never reach, whatever its scope: tokens themselves, sign-in, AI provider
 * keys, backups (a whole copy of the data) and pairing new computers. Those need the owner in
 * the browser.
 */
export const TOKEN_FORBIDDEN = [
  '/api/v1/tokens',
  '/api/v1/auth',
  '/api/v1/providers',
  '/api/v1/backups',
  '/api/v1/devices/pairing-codes',
] as const;

const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * Signs a request in with `Authorization: Bearer acc_pat_…` when it has no session cookie
 * (Phase 6 · M40, TDR 0046). Register after the session hook.
 */
export function registerTokenHook(app: FastifyInstance, tokens: TokenService): void {
  app.decorateRequest('apiToken', null);
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/v1/') || request.user) return;
    // Webhooks carry their own bearer token (M17); only acc_pat_ tokens are handled here.
    if (request.url.startsWith(WEBHOOK_PATH_PREFIX)) return;
    const secret = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!secret?.startsWith(API_TOKEN_PREFIX)) return;
    const hit = await tokens.validate(secret);
    if (!hit) throw new AppError(401, 'invalid_token', 'This token is unknown or has expired');
    const path = request.url.split('?')[0]!;
    if (TOKEN_FORBIDDEN.some((p) => path === p || path.startsWith(`${p}/`))) {
      throw new AppError(403, 'token_forbidden', 'Tokens cannot be used for this; use the app');
    }
    if (hit.scope === 'read' && !READ_METHODS.has(request.method)) {
      throw new AppError(403, 'token_scope', 'This token may only read');
    }
    request.user = hit.user;
    request.apiToken = { id: hit.tokenId, scope: hit.scope };
  });
}
