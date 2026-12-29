import { updateSettingsRequestSchema, type UserSettings } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { AuditService } from '../audit/service.js';

const { userSettings } = schema;

export const DEFAULT_SETTINGS: UserSettings = {
  theme: 'dark',
  language: 'en',
  assistantName: 'Jarvis',
  personality: 'butler',
  personaNotes: '',
  autoStartPlans: true,
  useMemory: true,
};

export type SettingsService = ReturnType<typeof createSettingsService>;

/** User preferences (spec §5.1, §5.3). Users without a row get the defaults. */
export function createSettingsService(deps: { db: Database; audit: AuditService }) {
  const { db, audit } = deps;

  async function get(userId: string): Promise<UserSettings> {
    const [row] = await db
      .select({
        theme: userSettings.theme,
        language: userSettings.language,
        assistantName: userSettings.assistantName,
        personality: userSettings.personality,
        personaNotes: userSettings.personaNotes,
        autoStartPlans: userSettings.autoStartPlans,
        useMemory: userSettings.useMemory,
      })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    return row ?? DEFAULT_SETTINGS;
  }

  return {
    get,

    async update(userId: string, input: unknown): Promise<UserSettings> {
      const changes = updateSettingsRequestSchema.parse(input);
      const current = await get(userId);
      const next: UserSettings = {
        theme: changes.theme ?? current.theme,
        language: changes.language ?? current.language,
        assistantName: changes.assistantName ?? current.assistantName,
        personality: changes.personality ?? current.personality,
        personaNotes: changes.personaNotes ?? current.personaNotes,
        autoStartPlans: changes.autoStartPlans ?? current.autoStartPlans,
        useMemory: changes.useMemory ?? current.useMemory,
      };
      await db
        .insert(userSettings)
        .values({ userId, ...next })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { ...next, updatedAt: new Date() },
        });
      await audit.record({
        actorType: 'user',
        actorId: userId,
        action: 'settings.update',
        metadata: changes,
      });
      return next;
    },
  };
}
