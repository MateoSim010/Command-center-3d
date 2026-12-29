import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// connection string'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Max login/registration attempts per IP per 15 minutes. */
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10000).default(10),
  /**
   * 32-byte master key (base64) that wraps the data keys of stored credentials (TDR 0006).
   * Generate with: openssl rand -base64 32. Losing it makes stored API keys unreadable.
   */
  MASTER_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /**
   * Folder of the built web app (apps/web/dist). When set, the server also serves the app, so
   * a local install runs on one address (pnpm local:start).
   */
  WEB_DIST: z.string().min(1).optional(),
  /**
   * Folder for encrypted backups of the database (M37). Default: .acc/backups in the home
   * folder. Put it on another disk, or copy the files elsewhere, so a broken disk loses neither.
   */
  BACKUP_DIR: z.string().min(1).optional(),
  /**
   * Set to true only behind a reverse proxy (self-hosting with HTTPS, M39): client addresses
   * then come from X-Forwarded-For, so sign-in limits apply per visitor, not to the proxy.
   */
  TRUST_PROXY: z.stringbool().default(false),
  /** Optional Anthropic API base URL override (tests point this at a mock server). */
  ANTHROPIC_BASE_URL: z.url().optional(),
  /**
   * host:port pairs research may read although they are not on the public internet. Leave it
   * unset: only the end-to-end tests set it, for their local stand-in web server (TDR 0036).
   */
  RESEARCH_ALLOW_HOSTS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean),
    ),
});

export type Config = z.infer<typeof configSchema>;

/**
 * Validates configuration from the environment. Throws with a readable list of problems
 * so the server refuses to start misconfigured (docs/security-model.md).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  return result.data;
}
