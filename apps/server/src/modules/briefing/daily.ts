import {
  type DailyBriefing,
  type DailySummary,
  type Language,
  type QuietHours,
  updateDailyBriefingRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { localParts } from '../../time.js';
import type { AuditService } from '../audit/service.js';
import { chosenInQuiet, inQuietHours } from '../notifications/quiet.js';
import type { Notify } from '../notifications/service.js';
import type { BriefingService } from './service.js';

const { userSettings } = schema;

/** How often due daily briefings are looked for. */
export const DAILY_BRIEFING_MS = 60_000;
const DAY = 24 * 3_600_000;

/**
 * The local date whose briefing is due at `now`, or null: at or after the owner's time on a day
 * it was not sent yet.
 */
export function dueDate(
  now: Date,
  setting: { time: string | null; timeZone: string | null; last: string | null },
): string | null {
  if (!setting.time) return null;
  const local = localParts(now, setting.timeZone ?? 'UTC');
  return local.time >= setting.time && setting.last !== local.date ? local.date : null;
}

/**
 * The "last sent" date to store when the owner sets a time: a time already passed today waits for
 * tomorrow (turning it on in the evening does not send a morning briefing at once).
 */
export function lastOnSet(now: Date, time: string | null, timeZone: string): string | null {
  const local = localParts(now, timeZone);
  return time && local.time >= time ? local.date : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a voice satellite says, in the owner's language; only the counts that are not zero. */
export function spokenSummary(s: DailySummary, language: 'en' | 'nl'): string {
  const nl = language === 'nl';
  const parts = [
    s.completed && (nl ? `${s.completed} klaar` : `${s.completed} done`),
    s.failed && (nl ? `${s.failed} mislukt` : `${s.failed} failed`),
    s.waiting &&
      (nl
        ? `${plural(s.waiting, 'taak wacht', 'taken wachten')} op jou`
        : `${plural(s.waiting, 'task waits', 'tasks wait')} for you`),
    s.running && (nl ? `${s.running} bezig` : `${s.running} running`),
    s.queued && (nl ? `${s.queued} in de wachtrij` : `${s.queued} queued`),
  ].filter(Boolean) as string[];
  if (parts.length === 0) {
    return nl
      ? 'Je dagelijkse briefing: sinds gisteren is er niets gebeurd.'
      : 'Your daily briefing: nothing happened since yesterday.';
  }
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} ${nl ? 'en' : 'and'} ${parts.at(-1)}`;
  return nl
    ? `Je dagelijkse briefing. Sinds gisteren: ${list}.`
    : `Your daily briefing. Since yesterday: ${list}.`;
}

export type DailyBriefingService = ReturnType<typeof createDailyBriefingService>;

/**
 * The daily briefing (Phase 11 · M64, TDR 0070). Once a day, at or after the owner's chosen time
 * in their time zone, a notification counts what happened in the last 24 hours (from the history
 * only); a voice satellite that runs says it. A computer that was off at that time sends it when
 * the Command Center starts later that day, never twice on one day.
 */
export function createDailyBriefingService(deps: {
  db: Database;
  briefing: BriefingService;
  notify: Notify;
  audit: AuditService;
  log: FastifyBaseLogger;
  language: (ownerId: string) => Promise<Language>;
  /** Says something on the owner's voice satellites; how many were reached. */
  announce: (ownerId: string, text: string, language: Language) => number;
  /** The owner's quiet hours (M65). */
  quietHours: (ownerId: string) => Promise<QuietHours>;
}) {
  const { db } = deps;

  async function get(ownerId: string): Promise<DailyBriefing> {
    const [row] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, ownerId))
      .limit(1);
    return {
      time: row?.dailyBriefingTime ?? null,
      timeZone: row?.dailyBriefingTimeZone ?? 'UTC',
      speak: row?.dailyBriefingSpeak ?? true,
    };
  }

  /** Sends one owner's briefing for a local date; false when it was already sent. */
  async function send(ownerId: string, date: string, now: Date): Promise<boolean> {
    // Claimed first, so two looks at once (or two server processes) send it once.
    const [claimed] = await db
      .update(userSettings)
      .set({ dailyBriefingLast: date })
      .where(
        and(
          eq(userSettings.userId, ownerId),
          or(isNull(userSettings.dailyBriefingLast), ne(userSettings.dailyBriefingLast, date)),
        ),
      )
      .returning({ speak: userSettings.dailyBriefingSpeak });
    if (!claimed) return false;
    const b = await deps.briefing.briefing(ownerId, {
      since: new Date(now.getTime() - DAY).toISOString(),
    });
    const summary: DailySummary = {
      completed: b.tasks.completed,
      failed: b.tasks.failed,
      waiting: b.tasks.waiting,
      running: b.tasks.running,
      queued: b.tasks.queued,
    };
    await deps.notify(ownerId, {
      kind: 'daily_briefing',
      priority: summary.waiting > 0 || summary.failed > 0 ? 'high' : 'normal',
      title: date,
      body: JSON.stringify(summary),
      link: '/',
      dedupeKey: `daily:${date}`,
      // The owner chose this moment themselves: quiet hours and bundling do not hold it.
      now: true,
    });
    let spoken = 0;
    if (claimed.speak) {
      // The voice satellite has no German voice yet: English is understood better than Dutch.
      const chosen = await deps.language(ownerId);
      const language = chosen === 'nl' ? 'nl' : 'en';
      spoken = deps.announce(ownerId, spokenSummary(summary, language), language);
    }
    await deps.audit.record({
      actorType: 'system',
      actorId: null,
      ownerId,
      action: 'briefing.daily',
      targetType: 'user',
      targetId: ownerId,
      metadata: { date, ...summary, spoken },
    });
    return true;
  }

  return {
    get,

    async update(ownerId: string, input: unknown): Promise<DailyBriefing> {
      const changes = updateDailyBriefingRequestSchema.parse(input);
      const current = await get(ownerId);
      const next: DailyBriefing = {
        time: changes.time !== undefined ? changes.time : current.time,
        timeZone: changes.timeZone ?? current.timeZone,
        speak: changes.speak ?? current.speak,
      };
      const values = {
        dailyBriefingTime: next.time,
        dailyBriefingTimeZone: next.timeZone,
        dailyBriefingSpeak: next.speak,
      };
      // A time set later today than now still comes today; one set earlier waits for tomorrow
      // (otherwise turning it on in the evening would send a "morning" briefing at once).
      let last: string | null | undefined;
      if (changes.time !== undefined || changes.timeZone !== undefined) {
        last = lastOnSet(new Date(), next.time, next.timeZone);
      }
      await db
        .insert(userSettings)
        .values({
          userId: ownerId,
          ...values,
          ...(last !== undefined && { dailyBriefingLast: last }),
        })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: {
            ...values,
            ...(last !== undefined && { dailyBriefingLast: last }),
            updatedAt: new Date(),
          },
        });
      await deps.audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'settings.daily_briefing',
        targetType: 'user',
        targetId: ownerId,
        metadata: changes,
      });
      return next;
    },

    /** Sends every briefing that is due now; how many were sent. */
    async runDue(now = new Date()): Promise<number> {
      const rows = await db
        .select({
          ownerId: userSettings.userId,
          time: userSettings.dailyBriefingTime,
          timeZone: userSettings.dailyBriefingTimeZone,
          last: userSettings.dailyBriefingLast,
        })
        .from(userSettings)
        .where(isNotNull(userSettings.dailyBriefingTime));
      let sent = 0;
      for (const row of rows) {
        try {
          const date = dueDate(now, row);
          if (!date || !row.time) continue;
          // A late start of the computer in quiet hours stays quiet; a time the owner chose
          // inside their quiet hours is theirs to choose.
          const quiet = await deps.quietHours(row.ownerId);
          if (inQuietHours(now, quiet) && !chosenInQuiet(row.time, quiet)) continue;
          if (await send(row.ownerId, date, now)) sent++;
        } catch (err) {
          deps.log.warn({ err, ownerId: row.ownerId }, 'could not send the daily briefing');
        }
      }
      return sent;
    },
  };
}
