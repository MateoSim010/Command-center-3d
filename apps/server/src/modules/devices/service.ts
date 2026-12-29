import { randomInt } from 'node:crypto';
import {
  type AgentMethod,
  type AgentRoot,
  type AgentTask,
  type Device,
  type DeviceKind,
  FILE_CHUNK_BYTES,
  fileChunkResultSchema,
  fileQuerySchema,
  listFilesResultSchema,
  type ListFilesResult,
  pairDeviceRequestSchema,
  type PairDeviceResponse,
  type PairingCodeResponse,
  readFileResultSchema,
  type ReadFileResult,
  type AgentMcpServer,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { generateSessionToken, hashSessionToken } from '@acc/security';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from './hub.js';

const { devices, devicePairingCodes } = schema;

export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newPairingCode(): string {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

const notFound = () => new AppError(404, 'device_not_found', 'Device not found');

export type DevicesService = ReturnType<typeof createDevicesService>;

/** Live state of a connected device, as its hub knows it. */
export interface DeviceStatus {
  online: boolean;
  agentVersion: string | null;
  roots: AgentRoot[];
  tasks: AgentTask[];
  desktop: boolean;
  pc: boolean;
  mcp: AgentMcpServer[];
}

/** Paired devices: local agents (spec §10.2) and voice satellites (TDR 0030). */
export function createDevicesService(deps: {
  db: Database;
  audit: AuditService;
  hub: () => AgentHub;
  /** Connections of voice satellites (absent in tests that have none). */
  voice?: () => { status(deviceId: string): DeviceStatus; disconnect(deviceId: string): void };
}) {
  const { db, audit } = deps;

  async function ownedDevice(ownerId: string, deviceId: string) {
    const [row] = await db
      .select({ id: devices.id, ownerId: devices.ownerId, name: devices.name })
      .from(devices)
      .where(
        and(
          eq(devices.id, deviceId),
          eq(devices.ownerId, ownerId),
          eq(devices.kind, 'agent'),
          isNull(devices.revokedAt),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    return row;
  }

  async function callAgent<T>(
    ownerId: string,
    deviceId: string,
    method: AgentMethod,
    query: unknown,
    result: z.ZodType<T>,
  ): Promise<T> {
    const params = fileQuerySchema.parse(query);
    const device = await ownedDevice(ownerId, deviceId);
    const action = method === 'fs.list' ? 'local.list' : 'local.read';
    const metadata = { device: device.name, root: params.root, path: params.path };
    try {
      const raw = await deps.hub().request(device, method, params);
      const parsed = result.safeParse(raw);
      if (!parsed.success) {
        throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action,
        targetType: 'device',
        targetId: device.id,
        metadata,
      });
      return parsed.data;
    } catch (err) {
      // Refusals are audited too: they show attempts to reach what is not allowed.
      if (err instanceof AppError && (err.code === 'outside_root' || err.code === 'excluded')) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'local.denied',
          targetType: 'device',
          targetId: device.id,
          metadata: { ...metadata, method, reason: err.code },
        });
      }
      throw err;
    }
  }

  return {
    async createPairingCode(ownerId: string): Promise<PairingCodeResponse> {
      const code = newPairingCode();
      const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
      await db
        .insert(devicePairingCodes)
        .values({ codeHash: hashSessionToken(code), ownerId, expiresAt });
      return { code, expiresAt: expiresAt.toISOString() };
    },

    /** Redeems a pairing code (called by the agent, without a session). */
    async pair(input: unknown): Promise<PairDeviceResponse> {
      const req = pairDeviceRequestSchema.parse(input);
      const [claimed] = await db
        .update(devicePairingCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(devicePairingCodes.codeHash, hashSessionToken(req.code)),
            isNull(devicePairingCodes.usedAt),
            gt(devicePairingCodes.expiresAt, new Date()),
          ),
        )
        .returning({ ownerId: devicePairingCodes.ownerId });
      if (!claimed) {
        throw new AppError(
          400,
          'invalid_pairing_code',
          'This pairing code is not valid or has expired. Create a new one in Settings.',
        );
      }
      const token = generateSessionToken();
      const [device] = await db
        .insert(devices)
        .values({
          ownerId: claimed.ownerId,
          name: req.name,
          kind: req.kind,
          platform: req.platform,
          tokenHash: hashSessionToken(token),
        })
        .returning({ id: devices.id, name: devices.name });
      await audit.record({
        actorType: 'system',
        ownerId: claimed.ownerId,
        action: 'device.pair',
        targetType: 'device',
        targetId: device!.id,
        metadata: { name: req.name, platform: req.platform, kind: req.kind },
      });
      return { device: device!, token };
    },

    /** The device a token belongs to, if it is of the given kind and not removed. */
    async authenticate(token: string, kind: DeviceKind = 'agent') {
      const [row] = await db
        .select({ id: devices.id, ownerId: devices.ownerId, name: devices.name })
        .from(devices)
        .where(
          and(
            eq(devices.tokenHash, hashSessionToken(token)),
            eq(devices.kind, kind),
            isNull(devices.revokedAt),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async touch(deviceId: string) {
      await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, deviceId));
    },

    async list(ownerId: string): Promise<Device[]> {
      const rows = await db
        .select()
        .from(devices)
        .where(and(eq(devices.ownerId, ownerId), isNull(devices.revokedAt)))
        .orderBy(asc(devices.createdAt));
      const offline: DeviceStatus = {
        online: false,
        agentVersion: null,
        roots: [],
        tasks: [],
        desktop: false,
        pc: false,
        mcp: [],
      };
      return rows.map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind,
        platform: d.platform,
        voiceConversationId: d.voiceConversationId,
        createdAt: d.createdAt.toISOString(),
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        ...(d.kind === 'voice'
          ? (deps.voice?.().status(d.id) ?? offline)
          : deps.hub().status(d.id)),
      }));
    },

    /** Removes a device: its token stops working at once and its connection is closed. */
    async remove(ownerId: string, deviceId: string): Promise<void> {
      const [row] = await db
        .update(devices)
        .set({ revokedAt: new Date() })
        .where(
          and(eq(devices.id, deviceId), eq(devices.ownerId, ownerId), isNull(devices.revokedAt)),
        )
        .returning({ id: devices.id, name: devices.name, kind: devices.kind });
      if (!row) throw notFound();
      if (row.kind === 'voice') deps.voice?.().disconnect(row.id);
      else deps.hub().disconnect(row.id);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'device.remove',
        targetType: 'device',
        targetId: row.id,
        metadata: { name: row.name },
      });
    },

    listFiles: (ownerId: string, deviceId: string, query: unknown): Promise<ListFilesResult> =>
      callAgent(ownerId, deviceId, 'fs.list', query, listFilesResultSchema),

    readFile: (ownerId: string, deviceId: string, query: unknown): Promise<ReadFileResult> =>
      callAgent(ownerId, deviceId, 'fs.read', query, readFileResultSchema),

    /**
     * Any file in an allowed folder, as bytes (M44: 3D models; up to 32 MB), read in chunks.
     * Audited once, like a text read; refusals are audited as local.denied.
     */
    async readBinary(
      ownerId: string,
      deviceId: string,
      query: unknown,
    ): Promise<{ path: string; size: number; bytes: Buffer }> {
      const params = fileQuerySchema.parse(query);
      const device = await ownedDevice(ownerId, deviceId);
      const status = deps.hub().status(device.id);
      if (status.online && !status.binaryFiles) {
        throw new AppError(
          409,
          'agent_outdated',
          'Update and restart the agent on this computer to open this kind of file',
        );
      }
      const metadata = { device: device.name, root: params.root, path: params.path };
      try {
        const parts: Buffer[] = [];
        let size = -1;
        let modifiedAt = '';
        let path = params.path;
        let offset = 0;
        do {
          const raw = await deps
            .hub()
            .request(device, 'fs.chunk', { ...params, offset, length: FILE_CHUNK_BYTES });
          const chunk = fileChunkResultSchema.safeParse(raw);
          if (!chunk.success || chunk.data.offset !== offset) {
            throw new AppError(502, 'device_bad_response', 'The device sent an invalid answer');
          }
          if (size !== -1 && (chunk.data.size !== size || chunk.data.modifiedAt !== modifiedAt)) {
            throw new AppError(
              409,
              'file_changed',
              'The file changed while it was read; try again',
            );
          }
          ({ size, modifiedAt, path } = chunk.data);
          const bytes = Buffer.from(chunk.data.data, 'base64');
          if (bytes.length === 0 && offset < size) {
            throw new AppError(
              409,
              'file_changed',
              'The file changed while it was read; try again',
            );
          }
          parts.push(bytes);
          offset += bytes.length;
        } while (offset < size);
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: 'local.read',
          targetType: 'device',
          targetId: device.id,
          metadata: { ...metadata, bytes: size },
        });
        return { path, size, bytes: Buffer.concat(parts) };
      } catch (err) {
        if (err instanceof AppError && (err.code === 'outside_root' || err.code === 'excluded')) {
          await audit.record({
            actorType: 'user',
            actorId: ownerId,
            action: 'local.denied',
            targetType: 'device',
            targetId: device.id,
            metadata: { ...metadata, method: 'fs.chunk', reason: err.code },
          });
        }
        throw err;
      }
    },
  };
}
