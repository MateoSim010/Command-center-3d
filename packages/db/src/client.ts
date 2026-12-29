import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

export type Database = ReturnType<typeof createDatabase>['db'];

/**
 * Creates a connection pool and a typed Drizzle instance.
 * Call `close()` on shutdown so the process can exit cleanly.
 */
export function createDatabase(url: string, options: { max?: number } = {}) {
  const sql = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return {
    db,
    sql,
    /** Round-trip check used by the health endpoint. */
    ping: async (): Promise<void> => {
      await sql`select 1`;
    },
    close: async (): Promise<void> => {
      await sql.end({ timeout: 5 });
    },
  };
}
