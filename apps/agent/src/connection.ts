import os from 'node:os';
import {
  AGENT_CLOSE,
  AGENT_PROTOCOL_VERSION,
  type AgentHello,
  type AgentResponse,
  agentRequestSchema,
  agentWelcomeSchema,
  pairDeviceResponseSchema,
  type PairDeviceResponse,
} from '@acc/contracts';
import { type AgentConfig, defaultWorkspacesDir } from './config.js';
import { AgentError } from './guard.js';
import { type DesktopDriver, desktopDriver } from './desktop.js';
import { type PcDriver, pcDriver } from './pc.js';
import { createContext, handle } from './handlers.js';

export const AGENT_VERSION = '0.2.0';

export type AgentStatus = 'connecting' | 'online' | 'offline' | 'stopped';
export type StopReason = 'requested' | 'unauthorized' | 'replaced';

export interface AgentOptions {
  /** Tasks may be left out (none offered). */
  config: Omit<AgentConfig, 'tasks' | 'desktop' | 'mcp' | 'pc'> & {
    tasks?: AgentConfig['tasks'];
    desktop?: boolean;
    /** Quick actions (M51); default on. */
    pc?: boolean;
    mcp?: AgentConfig['mcp'];
  };
  onStatus?: (status: AgentStatus, detail?: string) => void;
  /** The desktop driver (tests: a fake); default: the one for this computer. */
  desktopDriver?: DesktopDriver;
  /** The quick-action driver (tests: a fake); default: the one for this computer. */
  pcDriver?: PcDriver;
  /** Reconnect delays in ms; the last one repeats. */
  backoff?: number[];
}

export interface RunningAgent {
  /** Resolves when the agent stops for good (stop() called, or the server rejected it). */
  done: Promise<StopReason>;
  stop: () => void;
}

export function agentPlatform(): AgentHello['platform'] {
  const p = process.platform;
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other';
}

/** The WebSocket endpoint for a server URL: http(s)://host → ws(s)://host/api/v1/agent/connect. */
export function connectUrl(serverUrl: string): string {
  const url = new URL('/api/v1/agent/connect', serverUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** Redeems a pairing code shown in the web app. Returns the device and its token. */
export async function pairDevice(
  serverUrl: string,
  code: string,
  name = os.hostname(),
): Promise<PairDeviceResponse> {
  const res = await fetch(new URL('/api/v1/devices/pair', serverUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-acc-request': '1' },
    body: JSON.stringify({ code, name: name.slice(0, 64), platform: agentPlatform() }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (body as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    throw new Error(`Pairing failed: ${message}`);
  }
  return pairDeviceResponseSchema.parse(body);
}

/**
 * Connects to the server and answers its requests until stopped. Reconnects with backoff when
 * the connection drops; stops for good if the server says the token is no longer valid.
 */
export function startAgent(opts: AgentOptions): RunningAgent {
  const { config } = opts;
  if (!config.serverUrl || !config.token) {
    throw new Error('This computer is not paired yet. Run: acc-agent pair <server-url> <code>');
  }
  const url = connectUrl(config.serverUrl);
  const token = config.token;
  const backoff = opts.backoff ?? [1000, 2000, 5000, 10_000, 30_000];
  const ctx = createContext(
    config.roots,
    config.exclude,
    config.tasks ?? [],
    config.workspacesDir ?? defaultWorkspacesDir(),
    { enabled: config.desktop ?? false, driver: opts.desktopDriver ?? desktopDriver() },
    config.mcp ?? [],
    { enabled: config.pc ?? true, driver: opts.pcDriver ?? pcDriver() },
  );
  const report = opts.onStatus ?? (() => {});

  let stopped = false;
  let socket: WebSocket | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let attempt = 0;
  let finish: (reason: StopReason) => void = () => {};
  const done = new Promise<StopReason>((resolve) => {
    finish = (reason) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(retryTimer);
      report('stopped', reason);
      resolve(reason);
    };
  });

  const connect = () => {
    if (stopped) return;
    report('connecting');
    const ws = new WebSocket(url);
    socket = ws;
    let welcomed = false;

    ws.addEventListener('open', () => {
      const hello: AgentHello = {
        type: 'hello',
        protocol: AGENT_PROTOCOL_VERSION,
        token,
        agentVersion: AGENT_VERSION,
        platform: agentPlatform(),
        roots: config.roots,
        tasks: config.tasks ?? [],
        desktop: config.desktop ?? false,
        pc: config.pc ?? true,
        binaryFiles: true,
        // Names and commands only: environment variables stay on this computer.
        mcp: (config.mcp ?? []).map(({ name, command, args }) => ({ name, command, args })),
      };
      ws.send(JSON.stringify(hello));
    });

    ws.addEventListener('message', (event) => {
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!welcomed) {
        const welcome = agentWelcomeSchema.safeParse(data);
        if (welcome.success) {
          welcomed = true;
          attempt = 0;
          report('online', welcome.data.deviceName);
        }
        return;
      }
      const request = agentRequestSchema.safeParse(data);
      if (!request.success) return;
      const { id, method, params } = request.data;
      void handle(ctx, method, params).then(
        (result) => send(ws, { type: 'response', id, ok: true, result }),
        (err: unknown) =>
          send(ws, {
            type: 'response',
            id,
            ok: false,
            error:
              err instanceof AgentError
                ? { code: err.code, message: err.message }
                : { code: 'internal', message: 'The agent could not complete this request' },
          }),
      );
    });

    ws.addEventListener('close', (event) => {
      if (socket === ws) socket = undefined;
      if (stopped) return;
      if (event.code === AGENT_CLOSE.unauthorized) return finish('unauthorized');
      if (event.code === AGENT_CLOSE.replaced) return finish('replaced');
      const delay = backoff[Math.min(attempt, backoff.length - 1)] ?? 30_000;
      attempt += 1;
      report('offline', `reconnecting in ${Math.round(delay / 1000)}s`);
      retryTimer = setTimeout(connect, delay);
    });
    // Errors are followed by a close event, which handles reconnecting.
    ws.addEventListener('error', () => {});
  };

  connect();
  return {
    done,
    stop: () => {
      for (const task of ctx.running.values()) task.stop('canceled');
      ctx.desktop.driver.close();
      void ctx.mcp.close();
      finish('requested');
      socket?.close(1000, 'agent stopped');
    },
  };
}

function send(ws: WebSocket, message: AgentResponse) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}
