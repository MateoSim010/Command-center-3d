import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@acc/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createReplyStore } from './modules/conversations/service.js';
import { recoverInterruptedPlans } from './modules/agents/plans.js';
import { recoverInterruptedReviews } from './modules/agents/review.js';
import { recoverInterruptedRuns } from './modules/agents/service.js';
import { recoverInterruptedApprovals } from './modules/git/service.js';
import { recoverInterruptedWorkflowRuns } from './modules/workflows/service.js';

const config = loadConfig();
const database = createDatabase(config.DATABASE_URL);

// Replies that were streaming when the server last stopped can never finish.
const interrupted = await createReplyStore(database.db).recoverInterrupted();
// Likewise approved operations (Git writes, task runs) that were in flight.
const interruptedOps = await recoverInterruptedApprovals(database.db);
// And agent runs: their next step can never come.
const interruptedRuns = await recoverInterruptedRuns(database.db);
// And plans still being drafted.
const interruptedPlans = await recoverInterruptedPlans(database.db);
// And reviews.
const interruptedReviews = await recoverInterruptedReviews(database.db);
// And workflow runs.
const interruptedWorkflows = await recoverInterruptedWorkflowRuns(database.db);
const app = await buildApp({
  config,
  db: database.db,
  pingDatabase: database.ping,
  version: process.env.npm_package_version ?? '0.0.0',
  backups: {
    dir: config.BACKUP_DIR ?? join(homedir(), '.acc', 'backups'),
    databaseUrl: config.DATABASE_URL,
  },
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await database.close();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
// Windows has no signals to send: the desktop icon's background app (scripts/local.mjs) asks here.
if (process.send) {
  process.on('message', (message) => {
    if (message === 'shutdown') void shutdown('shutdown message');
  });
}

if (interrupted > 0) app.log.warn({ interrupted }, 'marked interrupted replies as failed');
if (interruptedOps > 0) {
  app.log.warn({ interruptedOps }, 'marked interrupted approved operations as failed');
}
if (interruptedRuns > 0) app.log.warn({ interruptedRuns }, 'marked interrupted agent runs');
if (interruptedPlans > 0) app.log.warn({ interruptedPlans }, 'marked interrupted plans');
if (interruptedReviews > 0) app.log.warn({ interruptedReviews }, 'marked interrupted reviews');
if (interruptedWorkflows > 0) {
  app.log.warn({ interruptedWorkflows }, 'marked interrupted workflow runs');
}

await app.listen({ host: config.HOST, port: config.PORT });
