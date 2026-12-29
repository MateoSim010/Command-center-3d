import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Serves the built web app (apps/web/dist) from the API server, so a local install needs one
 * address. Files are only ever read from inside that folder; unknown paths get index.html
 * (client-side routes), unknown /api paths a JSON 404.
 */
export async function registerWebApp(app: FastifyInstance, dist: string): Promise<void> {
  const root = await realpath(dist);
  const index = await readFile(path.join(root, 'index.html'));

  app.get('/*', async (request, reply) => {
    const urlPath = decodeURIComponent(request.url.split('?')[0] ?? '/');
    if (urlPath.startsWith('/api/')) {
      return reply.status(404).send({
        error: { code: 'not_found', message: `Route GET ${urlPath} not found` },
      });
    }
    void reply.header('x-content-type-options', 'nosniff');
    void reply.header('referrer-policy', 'same-origin');
    void reply.header('x-frame-options', 'DENY');

    const candidate = path.resolve(root, `.${urlPath}`);
    const inside = candidate === root || candidate.startsWith(`${root}${path.sep}`);
    const type = TYPES[path.extname(candidate).toLowerCase()];
    if (inside && type && !urlPath.includes('\0')) {
      const s = await stat(candidate).catch(() => null);
      if (s?.isFile()) {
        // Vite puts a content hash in every asset name, so assets never change.
        void reply.header(
          'cache-control',
          urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
        return reply.type(type).send(await readFile(candidate));
      }
    }
    return reply.header('cache-control', 'no-cache').type(TYPES['.html']!).send(index);
  });
}
