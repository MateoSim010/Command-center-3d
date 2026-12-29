import { randomUUID } from 'node:crypto';
import {
  AGENT_CLOSE,
  type AgentErrorCode,
  type AgentHello,
  agentHelloSchema,
  type AgentMethod,
  agentResponseSchema,
  type AgentRoot,
  type AgentTask,
  type AgentWelcome,
  type AgentMcpServer,
} from '@acc/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { WebSocket } from 'ws';
import { AppError } from '../../http/errors.js';

const HELLO_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 30_000;
export const REQUEST_TIMEOUT_MS = 15_000;

/** HTTP status for each agent error; the agent's message is passed on to the user. */
const AGENT_ERROR_STATUS: Record<AgentErrorCode, number> = {
  unknown_root: 404,
  outside_root: 403,
  excluded: 403,
  not_found: 404,
  not_a_directory: 400,
  not_a_file: 400,
  too_large: 413,
  binary_file: 415,
  bad_request: 400,
  not_a_repository: 400,
  not_allowed: 403,
  stale: 409,
  git_failed: 422,
  unknown_task: 404,
  busy: 409,
  conflict: 409,
  desktop_off: 403,
  pc_off: 403,
  session_locked: 423,
  unsupported: 501,
  unknown_server: 404,
  server_failed: 502,
  internal: 502,
};

export interface AuthenticatedDevice {
  id: string;
  ownerId: string;
  name: string;
}

interface Connection {
  device: AuthenticatedDevice;
  socket: WebSocket;
  agentVersion: string;
  roots: AgentRoot[];
  tasks: AgentTask[];
  desktop: boolean;
  pc: boolean;
  mcp: AgentMcpServer[];
  binaryFiles: boolean;
  pending: Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
}

export interface AgentHubDeps {
  /** Checks an agent token; null when unknown or removed. */
  authenticate: (token: string) => Promise<AuthenticatedDevice | null>;
  /** Called on connect and disconnect, to keep last_seen_at current. */
  touch: (deviceId: string) => Promise<void>;
  log: FastifyBaseLogger;
}

export type AgentHub = ReturnType<typeof createAgentHub>;

/**
 * Live connections from local agents, kept in this process. One connection per device; a new
 * one replaces the old. Requests are matched to responses by id and time out.
 */
export function createAgentHub(deps: AgentHubDeps) {
  const connections = new Map<string, Connection>();

  function dropConnection(conn: Connection, reason: string) {
    if (connections.get(conn.device.id) === conn) connections.delete(conn.device.id);
    for (const p of conn.pending.values()) {
      p.reject(new AppError(409, 'device_offline', `The device went offline (${reason})`));
    }
    conn.pending.clear();
  }

  function accept(socket: WebSocket) {
    let conn: Connection | undefined;
    let alive = true;
    const helloTimer = setTimeout(
      () => socket.close(AGENT_CLOSE.protocolError, 'hello expected'),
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
        const hello = agentHelloSchema.safeParse(data);
        if (!hello.success) return socket.close(AGENT_CLOSE.protocolError, 'invalid hello');
        void onHello(hello.data);
        return;
      }
      const response = agentResponseSchema.safeParse(data);
      if (!response.success) return;
      const pending = conn.pending.get(response.data.id);
      if (!pending) return;
      conn.pending.delete(response.data.id);
      if (response.data.ok) pending.resolve(response.data.result);
      else {
        const { code, message } = response.data.error;
        pending.reject(new AppError(AGENT_ERROR_STATUS[code], code, message));
      }
    });

    async function onHello(hello: AgentHello) {
      const device = await deps.authenticate(hello.token).catch(() => null);
      if (!device) return socket.close(AGENT_CLOSE.unauthorized, 'unknown device');
      if (socket.readyState !== socket.OPEN) return;
      const previous = connections.get(device.id);
      conn = {
        device,
        socket,
        agentVersion: hello.agentVersion,
        roots: hello.roots,
        tasks: hello.tasks,
        desktop: hello.desktop,
        pc: hello.pc,
        mcp: hello.mcp,
        binaryFiles: hello.binaryFiles,
        pending: new Map(),
      };
      connections.set(device.id, conn);
      if (previous) {
        dropConnection(previous, 'replaced');
        previous.socket.close(AGENT_CLOSE.replaced, 'replaced by a new connection');
      }
      const welcome: AgentWelcome = {
        type: 'welcome',
        deviceId: device.id,
        deviceName: device.name,
      };
      socket.send(JSON.stringify(welcome));
      void deps.touch(device.id).catch(() => {});
      deps.log.info({ deviceId: device.id, roots: hello.roots.length }, 'agent connected');
    }

    socket.on('close', () => {
      clearTimeout(helloTimer);
      clearInterval(heartbeat);
      if (!conn) return;
      dropConnection(conn, 'disconnected');
      void deps.touch(conn.device.id).catch(() => {});
      deps.log.info({ deviceId: conn.device.id }, 'agent disconnected');
    });
    socket.on('error', () => {});
  }

  return {
    accept,

    status(deviceId: string) {
      const conn = connections.get(deviceId);
      return conn
        ? {
            online: true,
            agentVersion: conn.agentVersion,
            roots: conn.roots,
            tasks: conn.tasks,
            desktop: conn.desktop,
            pc: conn.pc,
            mcp: conn.mcp,
            binaryFiles: conn.binaryFiles,
          }
        : {
            online: false,
            agentVersion: null,
            roots: [] as AgentRoot[],
            tasks: [] as AgentTask[],
            desktop: false,
            pc: false,
            mcp: [] as AgentMcpServer[],
            binaryFiles: false,
          };
    },

    /** Sends a request to the owner's device and waits for its answer. */
    request(
      device: { id: string; ownerId: string },
      method: AgentMethod,
      params: unknown,
      timeoutMs = REQUEST_TIMEOUT_MS,
    ): Promise<unknown> {
      const conn = connections.get(device.id);
      if (!conn || conn.device.ownerId !== device.ownerId) {
        return Promise.reject(
          new AppError(409, 'device_offline', 'This device is offline. Start the agent on it.'),
        );
      }
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          conn.pending.delete(id);
          reject(new AppError(504, 'device_timeout', 'The device did not answer in time'));
        }, timeoutMs);
        conn.pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        conn.socket.send(JSON.stringify({ type: 'request', id, method, params }));
      });
    },

    /** Closes a device's connection, e.g. when it is removed. */
    disconnect(deviceId: string, code: number = AGENT_CLOSE.unauthorized, reason = 'removed') {
      const conn = connections.get(deviceId);
      if (!conn) return;
      dropConnection(conn, reason);
      conn.socket.close(code, reason);
    },

    closeAll() {
      for (const conn of [...connections.values()]) {
        dropConnection(conn, 'server stopping');
        conn.socket.close(1001, 'server stopping');
      }
    },
  };
}
