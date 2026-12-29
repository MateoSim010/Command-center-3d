import {
  type ChatStreamEvent,
  VOICE_CLOSE,
  voiceClientFrameSchema,
  type VoiceHello,
  voiceHelloSchema,
  type VoiceServerFrame,
  type VoiceUtterance,
} from '@acc/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { WebSocket } from 'ws';
import { AppError } from '../../http/errors.js';
import type { AuthenticatedDevice } from '../devices/hub.js';
import type { DeviceStatus } from '../devices/service.js';
import type { VoiceService } from './service.js';

const HELLO_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 30_000;

interface Connection {
  device: AuthenticatedDevice;
  socket: WebSocket;
  version: string;
  /** The reply being generated, if any: one at a time per satellite. */
  active: { id: string; controller: AbortController } | null;
}

export type VoiceHub = ReturnType<typeof createVoiceHub>;

/**
 * Live connections from voice satellites (TDR 0030), kept in this process. Like the agent hub
 * (TDR 0011): the satellite connects out, proves itself with its device token in the first
 * frame, and one connection per satellite is kept.
 */
export function createVoiceHub(deps: {
  /** Checks a voice satellite's token; null when unknown, removed or not a satellite. */
  authenticate: (token: string) => Promise<AuthenticatedDevice | null>;
  touch: (deviceId: string) => Promise<void>;
  voice: VoiceService;
  log: FastifyBaseLogger;
}) {
  const connections = new Map<string, Connection>();

  const send = (socket: WebSocket, frame: VoiceServerFrame) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
  };

  function stopActive(conn: Connection) {
    conn.active?.controller.abort();
    conn.active = null;
  }

  async function answer(conn: Connection, utterance: VoiceUtterance) {
    const { id } = utterance;
    if (conn.active) {
      send(conn.socket, {
        type: 'reply.error',
        id,
        code: 'busy',
        message: 'Still answering the previous request.',
      });
      return;
    }
    const controller = new AbortController();
    conn.active = { id, controller };
    const toFrame = (event: ChatStreamEvent): VoiceServerFrame => {
      switch (event.type) {
        case 'start':
          return { type: 'reply.start', id, conversationId: event.message.conversationId };
        case 'delta':
          return { type: 'reply.delta', id, text: event.text };
        case 'done':
          return {
            type: 'reply.done',
            id,
            text: event.message.content,
            model: event.message.model,
          };
        case 'error':
          return { type: 'reply.error', id, code: event.code, message: event.message };
      }
    };
    try {
      await deps.voice.handleUtterance({
        device: conn.device,
        utterance,
        signal: controller.signal,
        onEvent: (event) => send(conn.socket, toFrame(event)),
        log: deps.log,
      });
    } catch (error) {
      // Nothing was started (no provider, budget reached, …): say why.
      const e = error instanceof AppError ? error : null;
      if (!e) deps.log.error({ err: error, deviceId: conn.device.id }, 'voice request failed');
      send(conn.socket, {
        type: 'reply.error',
        id,
        code: e?.code ?? 'internal_error',
        message: e?.message ?? 'The request could not be answered.',
      });
    } finally {
      if (conn.active?.id === id) conn.active = null;
    }
  }

  function accept(socket: WebSocket) {
    let conn: Connection | undefined;
    let alive = true;
    const helloTimer = setTimeout(
      () => socket.close(VOICE_CLOSE.protocolError, 'hello expected'),
      HELLO_TIMEOUT_MS,
    );
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, HEARTBEAT_MS);
    socket.on('pong', () => {
      alive = true;
    });

    socket.on('message', (raw, isBinary) => {
      let data: unknown;
      try {
        data = isBinary ? null : JSON.parse(Buffer.from(raw as Buffer).toString('utf8'));
      } catch {
        data = null;
      }
      if (!conn) {
        clearTimeout(helloTimer);
        const hello = voiceHelloSchema.safeParse(data);
        if (!hello.success) return socket.close(VOICE_CLOSE.protocolError, 'invalid hello');
        void onHello(hello.data);
        return;
      }
      const frame = voiceClientFrameSchema.safeParse(data);
      if (!frame.success) {
        const id = (data as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id.length <= 64) {
          send(socket, {
            type: 'reply.error',
            id,
            code: 'validation_error',
            message: frame.error.issues[0]?.message ?? 'Invalid request',
          });
        }
        return;
      }
      if (frame.data.type === 'stop') {
        if (conn.active?.id === frame.data.id) conn.active.controller.abort();
        return;
      }
      if (frame.data.type === 'action') {
        const device = conn.device;
        void deps.voice.recordAction(device, frame.data).catch((err: unknown) => {
          deps.log.warn({ err, deviceId: device.id }, 'could not record a voice action');
        });
        return;
      }
      void answer(conn, frame.data);
    });

    async function onHello(hello: VoiceHello) {
      const device = await deps.authenticate(hello.token).catch(() => null);
      if (!device) return socket.close(VOICE_CLOSE.unauthorized, 'unknown satellite');
      if (socket.readyState !== socket.OPEN) return;
      const previous = connections.get(device.id);
      conn = { device, socket, version: hello.version, active: null };
      connections.set(device.id, conn);
      if (previous) {
        stopActive(previous);
        previous.socket.close(VOICE_CLOSE.replaced, 'replaced by a new connection');
      }
      send(socket, { type: 'welcome', deviceId: device.id, deviceName: device.name });
      void deps.touch(device.id).catch(() => {});
      deps.log.info({ deviceId: device.id }, 'voice satellite connected');
    }

    socket.on('close', () => {
      clearTimeout(helloTimer);
      clearInterval(heartbeat);
      if (!conn) return;
      // Nobody is listening any more: stop paying for the reply.
      stopActive(conn);
      if (connections.get(conn.device.id) === conn) connections.delete(conn.device.id);
      void deps.touch(conn.device.id).catch(() => {});
      deps.log.info({ deviceId: conn.device.id }, 'voice satellite disconnected');
    });
    socket.on('error', () => {});
  }

  return {
    accept,

    status(deviceId: string): DeviceStatus {
      const conn = connections.get(deviceId);
      return {
        online: !!conn,
        agentVersion: conn?.version ?? null,
        roots: [],
        tasks: [],
        desktop: false,
        pc: false,
        mcp: [],
      };
    },

    /** Says something on every satellite of the owner that is connected (M64); how many. */
    announce(ownerId: string, text: string, language: string): number {
      let reached = 0;
      for (const conn of connections.values()) {
        if (conn.device.ownerId !== ownerId) continue;
        send(conn.socket, { type: 'announce', id: crypto.randomUUID(), text, language });
        reached++;
      }
      return reached;
    },

    /** Closes a satellite's connection, e.g. when it is removed. */
    disconnect(deviceId: string) {
      const conn = connections.get(deviceId);
      if (!conn) return;
      stopActive(conn);
      connections.delete(deviceId);
      conn.socket.close(VOICE_CLOSE.unauthorized, 'removed');
    },

    closeAll() {
      for (const conn of [...connections.values()]) {
        stopActive(conn);
        conn.socket.close(1001, 'server stopping');
      }
      connections.clear();
    },
  };
}
