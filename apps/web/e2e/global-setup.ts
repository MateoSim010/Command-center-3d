import { runMigrations } from '@acc/db/migrate';
import postgres from 'postgres';

/** Migrates and empties the end-to-end database so every run starts at first-run setup. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL must be set');
  await runMigrations(url);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`truncate table workflow_drafts, workflow_runs, workflow_triggers, workflow_versions, reviews, plan_steps, plans, agent_run_events, agent_runs, agents, approvals, knowledge_documents, project_resources, devices, device_pairing_codes, user_settings, usage_records, budgets, provider_connections, secrets, messages, conversations, workstreams, projects, sessions, audit_events, users restart identity cascade`;
  } finally {
    await sql.end();
  }
}
