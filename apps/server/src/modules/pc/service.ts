import {
  type ComputerAction,
  computerActionSchema,
  type PcActResponse,
  pcActResultSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';

const { devices } = schema;

export type PcService = ReturnType<typeof createPcService>;

/**
 * Quick actions on the owner's computer (Phase 9 · M51, TDR 0057): open an app, folder or
 * website, switch to a window, set the volume or media. They run at once, as the owner chose;
 * each is audited. The computer agent decides what a name means and refuses anything else.
 */
export function createPcService(deps: { db: Database; audit: AuditService; hub: () => AgentHub }) {
  const { db, audit } = deps;

  /** The computer to use: the one asked for, or the most recently seen one that is on. */
  async function pickComputer(ownerId: string, deviceId: string | undefined) {
    const rows = await db
      .select({ id: devices.id, ownerId: devices.ownerId, name: devices.name })
      .from(devices)
      .where(
        and(
          eq(devices.ownerId, ownerId),
          eq(devices.kind, 'agent'),
          isNull(devices.revokedAt),
          ...(deviceId ? [eq(devices.id, deviceId)] : []),
        ),
      )
      .orderBy(desc(devices.lastSeenAt));
    if (deviceId && rows.length === 0) {
      throw new AppError(404, 'device_not_found', 'Device not found');
    }
    const ready = rows.find((d) => {
      const s = deps.hub().status(d.id);
      return s.online && s.pc;
    });
    if (!ready) {
      if (rows.some((d) => deps.hub().status(d.id).online)) {
        throw new AppError(
          409,
          'pc_off',
          'Quick actions are off on your computer. Turn them on there with: pnpm agent pc on',
        );
      }
      throw new AppError(
        409,
        'no_computer',
        'No computer is online. Start the agent on your computer: pnpm agent start',
      );
    }
    return ready;
  }

  return {
    async act(
      ownerId: string,
      input: unknown,
      opts: { deviceId?: string | undefined; source: 'chat' | 'voice' | 'button' },
    ): Promise<PcActResponse> {
      const action: ComputerAction = computerActionSchema.parse(input);
      const device = await pickComputer(ownerId, opts.deviceId);
      const metadata = {
        device: device.name,
        action: action.action,
        ...(action.target !== undefined && { target: action.target }),
        ...(action.value !== undefined && { value: action.value }),
        source: opts.source,
      };
      try {
        const raw = await deps.hub().request(device, 'pc.act', action);
        const parsed = pcActResultSchema.safeParse(raw);
        if (!parsed.success) {
          throw new AppError(502, 'device_bad_response', 'The computer sent an invalid answer');
        }
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'pc.act',
          targetType: 'device',
          targetId: device.id,
          metadata: { ...metadata, done: parsed.data.done },
        });
        return { result: parsed.data, device: { id: device.id, name: device.name } };
      } catch (err) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'pc.failed',
          targetType: 'device',
          targetId: device.id,
          metadata: { ...metadata, reason: err instanceof AppError ? err.code : 'internal' },
        });
        throw err;
      }
    },
  };
}
