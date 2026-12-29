import { statfs } from 'node:fs/promises';
import {
  type MaintenanceRun,
  type SystemCheck,
  type SystemHealthResponse,
  type SystemStatus,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { AuditService } from '../audit/service.js';
import type { BackupService } from '../backups/service.js';
import type { AgentHub } from '../devices/hub.js';
import type { UsageService } from '../usage/service.js';

const { auditEvents, sessions, devicePairingCodes, devices, providerConnections, agentRuns } =
  schema;

const DAY_MS = 24 * 60 * 60 * 1000;
const GB = 1024 ** 3;
const PERIOD_MS = { daily: DAY_MS, weekly: 7 * DAY_MS } as const;

const worst = (a: SystemStatus, b: SystemStatus): SystemStatus =>
  a === 'error' || b === 'error' ? 'error' : a === 'warning' || b === 'warning' ? 'warning' : 'ok';

export type SystemService = ReturnType<typeof createSystemService>;

/**
 * System health and maintenance (Phase 6 · M38, TDR 0044). Checks measure; they never change
 * anything. Maintenance only removes data that has no use any more (expired sessions, old
 * pairing codes) and refreshes the database's statistics.
 */
export function createSystemService(deps: {
  db: Database;
  audit: AuditService;
  version: string;
  hub: Pick<AgentHub, 'status'>;
  usage: Pick<UsageService, 'summary'>;
  backups: Pick<BackupService, 'list'>;
  /** The folder whose disk is checked: the backup folder, else the working folder. */
  diskPath: string;
  startedAt?: Date;
}) {
  const { db, audit } = deps;
  const startedAt = deps.startedAt ?? new Date();

  async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
    const t = performance.now();
    const value = await fn();
    return { value, ms: Math.round(performance.now() - t) };
  }

  async function database(): Promise<SystemCheck> {
    try {
      const { value, ms } = await timed(() =>
        db.execute<{ size: string; connections: number }>(
          sql`select pg_database_size(current_database())::text as size, (select count(*)::int from pg_stat_activity where datname = current_database()) as connections`,
        ),
      );
      const row = [...value][0]!;
      return {
        id: 'database',
        status: ms > 500 ? 'warning' : 'ok',
        facts: { latencyMs: ms, sizeBytes: Number(row.size), connections: row.connections },
      };
    } catch {
      return { id: 'database', status: 'error', facts: { latencyMs: null } };
    }
  }

  async function disk(): Promise<SystemCheck> {
    try {
      const s = await statfs(deps.diskPath).catch(() => statfs(process.cwd()));
      const free = s.bavail * s.bsize;
      const total = s.blocks * s.bsize;
      const share = total ? free / total : 1;
      const status: SystemStatus =
        free < 1 * GB || share < 0.02 ? 'error' : free < 5 * GB || share < 0.1 ? 'warning' : 'ok';
      return { id: 'disk', status, facts: { freeBytes: free, totalBytes: total } };
    } catch {
      return { id: 'disk', status: 'warning', facts: { freeBytes: null, totalBytes: null } };
    }
  }

  async function backups(ownerId: string, now: Date): Promise<SystemCheck> {
    const l = await deps.backups.list(ownerId);
    if (!l.available) return { id: 'backups', status: 'warning', facts: { available: false } };
    const verified = l.backups.find((b) => b.status === 'verified');
    const newest = l.backups[0];
    const facts = {
      available: true,
      schedule: l.settings.schedule,
      lastVerifiedAt: verified?.createdAt ?? null,
      lastFailed: newest?.status === 'failed',
    };
    if (!verified || newest?.status === 'failed') return { id: 'backups', status: 'error', facts };
    if (l.settings.schedule === 'off') return { id: 'backups', status: 'warning', facts };
    const age = now.getTime() - Date.parse(verified.createdAt);
    return {
      id: 'backups',
      status: age > 2 * PERIOD_MS[l.settings.schedule] + DAY_MS / 4 ? 'warning' : 'ok',
      facts,
    };
  }

  async function computers(ownerId: string): Promise<SystemCheck> {
    const rows = await db
      .select({ id: devices.id })
      .from(devices)
      .where(
        and(eq(devices.ownerId, ownerId), eq(devices.kind, 'agent'), isNull(devices.revokedAt)),
      );
    const online = rows.filter((d) => deps.hub.status(d.id).online).length;
    return {
      id: 'computers',
      status: rows.length > 0 && online === 0 ? 'warning' : 'ok',
      facts: { online, total: rows.length },
    };
  }

  async function providers(ownerId: string): Promise<SystemCheck> {
    const rows = await db
      .select({ provider: providerConnections.provider, status: providerConnections.status })
      .from(providerConnections)
      .where(eq(providerConnections.ownerId, ownerId));
    const invalid = rows.filter((r) => r.status === 'invalid').map((r) => r.provider);
    return {
      id: 'providers',
      status: invalid.length ? 'warning' : 'ok',
      facts: { connected: rows.length, invalid: invalid.join(', ') || null },
    };
  }

  async function failures(ownerId: string, now: Date): Promise<SystemCheck> {
    const since = new Date(now.getTime() - DAY_MS);
    const [runs] = await db
      .select({ n: count() })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.ownerId, ownerId),
          inArray(agentRuns.status, ['failed', 'interrupted']),
          gte(agentRuns.createdAt, since),
        ),
      );
    const [flows] = await db
      .select({ n: count() })
      .from(schema.workflowRuns)
      .where(
        and(
          eq(schema.workflowRuns.ownerId, ownerId),
          inArray(schema.workflowRuns.status, ['failed', 'interrupted']),
          gte(schema.workflowRuns.createdAt, since),
        ),
      );
    const agentFailed = runs?.n ?? 0;
    const workflowFailed = flows?.n ?? 0;
    return {
      id: 'failures',
      status: agentFailed + workflowFailed > 0 ? 'warning' : 'ok',
      facts: { agentRuns: agentFailed, workflowRuns: workflowFailed },
    };
  }

  async function budget(ownerId: string): Promise<SystemCheck> {
    const s = await deps.usage.summary(ownerId);
    const exceeded = s.budgets.filter((b) => b.state === 'exceeded').length;
    const warned = s.budgets.filter((b) => b.state === 'warning').length;
    return {
      id: 'budget',
      status: exceeded ? 'error' : warned ? 'warning' : 'ok',
      facts: { spentUsd: s.total.costUsd, exceeded, warning: warned, budgets: s.budgets.length },
    };
  }

  function server(now: Date): SystemCheck {
    return {
      id: 'server',
      status: 'ok',
      facts: {
        version: deps.version,
        node: process.versions.node,
        uptimeS: Math.round((now.getTime() - startedAt.getTime()) / 1000),
        memoryBytes: process.memoryUsage().rss,
      },
    };
  }

  async function lastMaintenance(ownerId: string): Promise<MaintenanceRun | null> {
    const [row] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'maintenance.run'), eq(auditEvents.ownerId, ownerId)))
      .orderBy(desc(auditEvents.createdAt))
      .limit(1);
    if (!row) return null;
    return {
      at: row.createdAt.toISOString(),
      actor: row.actorType === 'user' ? 'user' : 'system',
      done: (row.metadata as { done?: Record<string, number> }).done ?? {},
    };
  }

  async function health(ownerId: string, now = new Date()): Promise<SystemHealthResponse> {
    const checks = await Promise.all([
      Promise.resolve(server(now)),
      database(),
      disk(),
      backups(ownerId, now),
      computers(ownerId),
      providers(ownerId),
      failures(ownerId, now),
      budget(ownerId),
    ]);
    return {
      checkedAt: now.toISOString(),
      overall: checks.reduce<SystemStatus>((a, c) => worst(a, c.status), 'ok'),
      checks,
      maintenance: { last: await lastMaintenance(ownerId) },
    };
  }

  /** Low-risk maintenance (spec §13.6): nothing the owner could still use is removed. */
  async function maintain(ownerId: string, actor: 'user' | 'system', now = new Date()) {
    const expired = await db
      .delete(sessions)
      .where(lt(sessions.expiresAt, now))
      .returning({ id: sessions.id });
    const codes = await db
      .delete(devicePairingCodes)
      .where(
        and(
          lt(devicePairingCodes.createdAt, new Date(now.getTime() - DAY_MS)),
          or(lt(devicePairingCodes.expiresAt, now), sql`${devicePairingCodes.usedAt} is not null`),
        ),
      )
      .returning({ c: devicePairingCodes.codeHash });
    await db.execute(sql`analyze`);
    const tables = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    const done = {
      expired_sessions: expired.length,
      old_pairing_codes: codes.length,
      analyze: [...tables][0]?.n ?? 0,
    };
    await audit.record({
      actorType: actor,
      actorId: actor === 'user' ? ownerId : null,
      ownerId,
      action: 'maintenance.run',
      metadata: { done },
    });
    return { at: now.toISOString(), actor, done } satisfies MaintenanceRun;
  }

  /** Runs maintenance for every owner whose last run is a day old or more. */
  async function runDue(now = new Date()): Promise<number> {
    const users = await db.select({ id: schema.users.id }).from(schema.users);
    let ran = 0;
    for (const u of users) {
      const last = await lastMaintenance(u.id);
      if (last && now.getTime() - Date.parse(last.at) < DAY_MS) continue;
      await maintain(u.id, 'system', now);
      ran += 1;
    }
    return ran;
  }

  return { health, maintain, runDue };
}
