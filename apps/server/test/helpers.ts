import { CSRF_HEADER } from '@acc/contracts';
import { createDatabase, type Database } from '@acc/db';
import { runMigrations } from '@acc/db/migrate';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { type AppDependencies, buildApp } from '../src/app.js';

export const testConfig: AppDependencies['config'] = {
  NODE_ENV: 'test',
  WEB_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
  SESSION_TTL_DAYS: 30,
  AUTH_RATE_LIMIT_MAX: 1000,
  // Test-only key (32 zero bytes). Real keys come from the environment.
  MASTER_KEY: Buffer.alloc(32).toString('base64'),
  ANTHROPIC_BASE_URL: undefined,
};

/** For unit tests of routes that never touch the database. */
export const noDatabase = {} as Database;

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/**
 * Real-database harness for integration tests. Migrates once, truncates all application
 * tables before each test. Test files run sequentially (see vitest.config.ts).
 */
export function createTestDatabase() {
  const database = createDatabase(TEST_DATABASE_URL ?? '', { max: 4 });
  return {
    ...database,
    async setup() {
      await runMigrations(TEST_DATABASE_URL ?? '');
    },
    async reset() {
      // Work a previous test left running (a reply still being written) can hold a lock the
      // truncate needs; Postgres then breaks the deadlock by cancelling the truncate. That work
      // finishes on its own, so try again a few times before failing.
      for (let attempt = 1; ; attempt++) {
        try {
          await truncateAll();
          return;
        } catch (err) {
          const deadlock = (err as { code?: string }).code === '40P01';
          if (!deadlock || attempt >= 5) throw err;
          await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        }
      }
    },
  };

  async function truncateAll() {
    await database.sql`truncate table workflow_drafts, workflow_runs, workflow_triggers, workflow_versions, reviews, plan_steps, plans, agent_run_events, agent_runs, agents, approvals, knowledge_documents, project_resources, devices, device_pairing_codes, user_settings, usage_records, budgets, provider_connections, secrets, messages, conversations, workstreams, projects, sessions, audit_events, users restart identity cascade`;
  }
}

export async function buildTestApp(
  db: Database,
  overrides: Partial<AppDependencies['config']> = {},
  extra: Pick<
    AppDependencies,
    | 'adapters'
    | 'onServices'
    | 'onTasks'
    | 'marketingFetch'
    | 'researchFetch'
    | 'researchWeb'
    | 'onResearch'
    | 'backups'
    | 'onBackups'
    | 'push'
    | 'onDailyBriefing'
    | 'onNotifications'
  > = {},
): Promise<FastifyInstance> {
  return buildApp({
    workflowSchedulerMs: 0,
    taskWorkerMs: 0,
    researchSchedulerMs: 0,
    backupSchedulerMs: 0,
    maintenanceSchedulerMs: 0,
    dailyBriefingMs: 0,
    alertsMs: 0,
    desktopSettleMs: 0,
    ...extra,
    config: { ...testConfig, ...overrides },
    db,
    pingDatabase: async () => {},
    version: 'test',
  });
}

/** Extracts `name=value` of the session cookie from a response, or null. */
export function sessionCookie(res: LightMyRequestResponse): string | null {
  const cookie = res.cookies.find((c) => c.name === 'acc_session');
  return cookie && cookie.value ? `acc_session=${cookie.value}` : null;
}

export const csrf = { [CSRF_HEADER]: '1' };

/** Registers the first user and returns a cookie header for authenticated requests. */
export async function signedIn(
  app: FastifyInstance,
): Promise<{ cookie: string; [k: string]: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    headers: csrf,
    payload: validRegistration,
  });
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error(`registration failed: ${res.statusCode} ${res.body}`);
  return { ...csrf, cookie };
}

export const validRegistration = {
  email: 'Owner@Example.com',
  password: 'a sufficiently long password',
  displayName: 'Owner',
};
