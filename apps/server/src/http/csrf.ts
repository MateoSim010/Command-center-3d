import { CSRF_HEADER, WEBHOOK_PATH_PREFIX } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence (docs/security-model.md, control 5): state-changing API requests must carry a
 * custom header. Browsers cannot add custom headers to cross-site requests without a CORS
 * preflight, and CORS only allows the configured web origin. SameSite=Lax cookies add a
 * second layer.
 */
export function registerCsrfProtection(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    if (
      !SAFE_METHODS.has(request.method) &&
      request.url.startsWith('/api/') &&
      // Webhooks carry their own token and never a session cookie, so there is nothing to forge.
      !request.url.startsWith(WEBHOOK_PATH_PREFIX) &&
      request.headers[CSRF_HEADER] !== '1'
    ) {
      done(new AppError(403, 'csrf_rejected', `Missing ${CSRF_HEADER} header`));
      return;
    }
    done();
  });
}
