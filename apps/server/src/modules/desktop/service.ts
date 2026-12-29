import {
  type DesktopAction,
  type DesktopControlRequest,
  desktopControlRequestSchema,
  desktopFrameSchema,
  type DesktopMode,
  type DesktopSession,
  type DesktopState,
  type DesktopStatus,
  desktopStatusSchema,
  type DesktopStep,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';

/** Screenshots for the model and the owner: fit in this box (Anthropic's sweet spot for UIs). */
export const FRAME_BOX = { maxWidth: 1280, maxHeight: 800 } as const;
/** Time for the screen to update after an action, before the next screenshot. */
const SETTLE_MS = 400;
const DEVICE_TIMEOUT_MS = 20_000;

interface Frame {
  image: Buffer;
  mediaType: 'image/jpeg' | 'image/png';
  at: Date;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  cursor: { x: number; y: number } | null;
}

interface Session {
  runId: string;
  ownerId: string;
  deviceId: string;
  deviceName: string;
  agentName: string;
  task: string;
  mode: DesktopMode;
  state: DesktopState;
  pending: DesktopStep | null;
  last: DesktopStep | null;
  frame: Frame | null;
  narration: string | null;
  startedAt: Date;
  signal: AbortSignal;
  /** The owner's answer to the pending step (step mode, or a question in any mode). */
  decision: 'allow' | 'skip' | null;
  /** The pending step is a question the agent asked (desktop_confirm, M52): it always waits. */
  asking: boolean;
  /** The owner used the computer since the agent last looked: the agent is told. */
  tookOver: boolean;
  wake: Set<() => void>;
}

/** What a desktop tool hands back: words for the model and the run's timeline, and the screen. */
export interface DesktopResult {
  text: string;
  image?: { mediaType: 'image/jpeg' | 'image/png'; data: string };
}

/** One action the model asked for, in screenshot pixels. */
export interface DesktopRequest {
  tool: string;
  summary: string;
  /** Where it acts on the latest screenshot (pixels), if anywhere. */
  at?: { x: number; y: number };
  /** Builds the action in screen pixels from `at`, converted. */
  action: (screen: { x: number; y: number } | null) => DesktopAction;
}

export type DesktopService = ReturnType<typeof createDesktopService>;

const { devices } = schema;

const sessionNotFound = () =>
  new AppError(404, 'not_found', 'No desktop session for this run (it may have finished)');

/**
 * Desktop control (Phase 5 · M26, TDR 0037). A session exists while a run operates a computer.
 * Only the latest screenshot is kept, in memory: nothing about the screen is stored (spec §17:
 * no continuous recording). Every action passes the owner's controls first: in step mode it
 * waits for a yes, and nothing happens while paused or while the owner has taken over.
 */
export function createDesktopService(deps: {
  db: Database;
  hub: AgentHub;
  audit: AuditService;
  log: FastifyBaseLogger;
  /** Waits between an action and its screenshot (tests: 0). */
  settleMs?: number;
}) {
  const { db, hub, audit } = deps;
  const sessions = new Map<string, Session>();
  const settleMs = deps.settleMs ?? SETTLE_MS;

  /** Tells the owner's open screens that a session changed (live updates, M20). */
  function announce(s: Session) {
    const payload = JSON.stringify({ owner: s.ownerId, topic: 'desktop', id: s.runId });
    db.execute(sql`select pg_notify('acc_live', ${payload})`).catch((err: unknown) =>
      deps.log.warn({ err }, 'desktop live notice failed'),
    );
  }

  function changed(s: Session) {
    for (const fn of [...s.wake]) fn();
    announce(s);
  }

  /** Resolves on the next change to the session; rejects when the run is stopped. */
  function nextChange(s: Session): Promise<void> {
    return new Promise((resolve, reject) => {
      if (s.signal.aborted) return reject(new AppError(409, 'stopped', 'The run was stopped'));
      const done = () => {
        s.wake.delete(done);
        s.signal.removeEventListener('abort', done);
        if (s.signal.aborted) reject(new AppError(409, 'stopped', 'The run was stopped'));
        else resolve();
      };
      s.wake.add(done);
      s.signal.addEventListener('abort', done, { once: true });
    });
  }

  const fraction = (s: Session, p: { x: number; y: number } | undefined | null) =>
    p && s.frame ? { x: p.x / s.frame.width, y: p.y / s.frame.height } : null;

  function view(s: Session): DesktopSession {
    return {
      runId: s.runId,
      agentName: s.agentName,
      task: s.task,
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      mode: s.mode,
      state: s.state,
      pending: s.pending,
      last: s.last,
      frame: s.frame && {
        at: s.frame.at.toISOString(),
        width: s.frame.width,
        height: s.frame.height,
        cursor: s.frame.cursor && {
          x: s.frame.cursor.x / s.frame.screenWidth,
          y: s.frame.cursor.y / s.frame.screenHeight,
        },
      },
      narration: s.narration,
      startedAt: s.startedAt.toISOString(),
    };
  }

  function owned(ownerId: string, runId: string): Session {
    const s = sessions.get(runId);
    if (!s || s.ownerId !== ownerId) throw sessionNotFound();
    return s;
  }

  async function device(ownerId: string, deviceId: string) {
    const [row] = await db
      .select({ id: devices.id, name: devices.name, kind: devices.kind })
      .from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.ownerId, ownerId), isNull(devices.revokedAt)))
      .limit(1);
    if (!row || row.kind !== 'agent') {
      throw new AppError(404, 'device_not_found', 'No such computer with a local agent');
    }
    return row;
  }

  async function screenshot(s: Session): Promise<Frame> {
    const raw = await hub.request(
      { id: s.deviceId, ownerId: s.ownerId },
      'desktop.screenshot',
      FRAME_BOX,
      DEVICE_TIMEOUT_MS,
    );
    const f = desktopFrameSchema.parse(raw);
    s.frame = {
      image: Buffer.from(f.image, 'base64'),
      mediaType: f.mediaType,
      at: new Date(),
      width: f.width,
      height: f.height,
      screenWidth: f.screenWidth,
      screenHeight: f.screenHeight,
      cursor: f.cursor,
    };
    return s.frame;
  }

  function described(frame: Frame, tookOver: boolean): DesktopResult {
    const cursor = frame.cursor
      ? ` The mouse pointer is at ${Math.round((frame.cursor.x * frame.width) / frame.screenWidth)},${Math.round((frame.cursor.y * frame.height) / frame.screenHeight)}.`
      : '';
    return {
      text:
        (tookOver
          ? 'The owner used the computer since your last step: look at this screen before you continue. '
          : '') +
        `Screenshot ${frame.width}×${frame.height} pixels; give positions in these pixels.${cursor}`,
      image: { mediaType: frame.mediaType, data: frame.image.toString('base64') },
    };
  }

  /** Waits while the owner has paused the session or taken over. */
  async function idle(s: Session) {
    while (s.state === 'paused' || s.state === 'takeover') await nextChange(s);
    if (s.signal.aborted) throw new AppError(409, 'stopped', 'The run was stopped');
  }

  /** Waits until the agent may act: not paused, not taken over, and (step mode) allowed. */
  async function gate(s: Session, step: DesktopStep, ask = false): Promise<'allow' | 'skip'> {
    for (;;) {
      if (s.signal.aborted) throw new AppError(409, 'stopped', 'The run was stopped');
      if (s.state === 'paused' || s.state === 'takeover') {
        await nextChange(s);
        continue;
      }
      if (s.mode === 'watch' && !ask) return 'allow';
      if (s.decision) {
        const answer = s.decision;
        s.decision = null;
        s.pending = null;
        s.asking = false;
        s.state = 'running';
        changed(s);
        return answer;
      }
      if (s.state !== 'waiting' || !s.pending) {
        s.state = 'waiting';
        s.pending = step;
        s.asking = ask;
        changed(s);
      }
      await nextChange(s);
    }
  }

  return {
    /** Whether a computer can be operated now (asked of its agent). */
    async check(ownerId: string, deviceId: string): Promise<DesktopStatus> {
      await device(ownerId, deviceId);
      if (!hub.status(deviceId).online) {
        return {
          enabled: false,
          supported: false,
          ready: false,
          reason: 'This computer is offline. Start the agent on it.',
        };
      }
      if (!hub.status(deviceId).desktop) {
        return {
          enabled: false,
          supported: true,
          ready: false,
          reason:
            'Desktop control is off on this computer. Turn it on there with: pnpm agent desktop on (then restart the agent).',
        };
      }
      return desktopStatusSchema.parse(
        await hub.request({ id: deviceId, ownerId }, 'desktop.status', {}, DEVICE_TIMEOUT_MS),
      );
    },

    /** Checks the computer and claims it for a run; refused when it cannot be used now. */
    async prepare(ownerId: string, deviceId: string) {
      const row = await device(ownerId, deviceId);
      if ([...sessions.values()].some((s) => s.deviceId === deviceId)) {
        throw new AppError(
          409,
          'desktop_busy',
          'Another run is using this computer’s desktop. Wait for it or stop it.',
        );
      }
      const status = await this.check(ownerId, deviceId);
      if (!status.ready) {
        throw new AppError(
          409,
          'desktop_unavailable',
          status.reason ?? 'The desktop is not available',
        );
      }
      return { deviceId: row.id, deviceName: row.name };
    },

    open(input: {
      runId: string;
      ownerId: string;
      deviceId: string;
      deviceName: string;
      agentName: string;
      task: string;
      mode: DesktopMode;
      signal: AbortSignal;
    }) {
      const s: Session = {
        ...input,
        state: 'running',
        pending: null,
        last: null,
        frame: null,
        narration: null,
        startedAt: new Date(),
        decision: null,
        asking: false,
        tookOver: false,
        wake: new Set(),
      };
      sessions.set(input.runId, s);
      announce(s);
    },

    /** The run ended: the session and its screenshot are dropped. */
    close(runId: string) {
      const s = sessions.get(runId);
      if (!s) return;
      sessions.delete(runId);
      for (const fn of [...s.wake]) fn();
      announce(s);
    },

    narrate(runId: string, text: string) {
      const s = sessions.get(runId);
      if (!s || !text.trim()) return;
      s.narration = text.trim().slice(0, 500);
      announce(s);
    },

    list(ownerId: string): DesktopSession[] {
      return [...sessions.values()].filter((s) => s.ownerId === ownerId).map(view);
    },

    get(ownerId: string, runId: string): DesktopSession {
      return view(owned(ownerId, runId));
    },

    frame(ownerId: string, runId: string) {
      const s = owned(ownerId, runId);
      if (!s.frame) throw new AppError(404, 'not_found', 'No screenshot yet');
      return { image: s.frame.image, mediaType: s.frame.mediaType };
    },

    /** The owner's controls: pause, resume, take over, give back, allow or skip a step, mode. */
    async control(ownerId: string, runId: string, input: unknown): Promise<DesktopSession> {
      const s = owned(ownerId, runId);
      const req: DesktopControlRequest = desktopControlRequestSchema.parse(input);
      const refuse = (message: string) => new AppError(409, 'invalid_state', message);
      switch (req.action) {
        case 'pause':
          if (s.state === 'takeover') throw refuse('You have taken over; give control back first.');
          s.state = 'paused';
          break;
        case 'resume':
          if (s.state !== 'paused') throw refuse('The session is not paused.');
          s.state = s.pending ? 'waiting' : 'running';
          break;
        case 'takeover':
          s.state = 'takeover';
          s.tookOver = true;
          break;
        case 'giveback':
          if (s.state !== 'takeover') throw refuse('You have not taken over.');
          s.state = s.pending ? 'waiting' : 'running';
          break;
        case 'allow':
        case 'skip':
          if (s.state !== 'waiting' || !s.pending) throw refuse('No step is waiting for you.');
          s.decision = req.action;
          break;
        case 'mode':
          s.mode = req.mode;
          // Switching to watch lets a waiting step go ahead; a question still needs an answer.
          if (req.mode === 'watch' && s.state === 'waiting' && !s.asking) s.decision = 'allow';
          break;
      }
      changed(s);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'desktop.control',
        targetType: 'agent_run',
        targetId: runId,
        metadata: { control: req.action, ...(req.action === 'mode' && { mode: req.mode }) },
      });
      return view(s);
    },

    /** Tools for desktop agents (M26). Errors become results the model can read. */
    tools: {
      /** The agent asks before a step that cannot be undone (M52); waits in every mode. */
      async confirm(runId: string, about: string): Promise<DesktopResult> {
        const s = sessions.get(runId);
        if (!s) throw sessionNotFound();
        const step: DesktopStep = {
          tool: 'desktop_confirm',
          summary: `Asks: ${about}`,
          target: null,
          at: new Date().toISOString(),
        };
        const answer = await gate(s, step, true);
        s.last = { ...step, at: new Date().toISOString() };
        changed(s);
        return {
          text:
            answer === 'allow'
              ? `The owner said yes: go ahead with "${about}".`
              : `The owner said no to "${about}". Do not do it; finish or choose another way.`,
        };
      },

      async look(runId: string): Promise<DesktopResult> {
        const s = sessions.get(runId);
        if (!s) throw sessionNotFound();
        // Looking changes nothing, so it needs no yes; it still waits while paused or taken over.
        await idle(s);
        const frame = await screenshot(s);
        const tookOver = s.tookOver;
        s.tookOver = false;
        s.last = {
          tool: 'desktop_screenshot',
          summary: 'Looked at the screen',
          target: null,
          at: new Date().toISOString(),
        };
        changed(s);
        return described(frame, tookOver);
      },

      async act(runId: string, req: DesktopRequest): Promise<DesktopResult> {
        const s = sessions.get(runId);
        if (!s) throw sessionNotFound();
        if (req.at) {
          if (!s.frame) {
            throw new AppError(
              400,
              'no_screenshot',
              'Take a screenshot first (desktop_screenshot).',
            );
          }
          if (req.at.x >= s.frame.width || req.at.y >= s.frame.height) {
            throw new AppError(
              400,
              'outside_screen',
              `That point is outside the screenshot (${s.frame.width}×${s.frame.height}).`,
            );
          }
        }
        const step: DesktopStep = {
          tool: req.tool,
          summary: req.summary,
          target: fraction(s, req.at),
          at: new Date().toISOString(),
        };
        if ((await gate(s, step)) === 'skip') {
          return {
            text: `The owner declined this step (${req.summary}). Do not try it again the same way: choose another way, ask in your answer, or finish.`,
          };
        }
        // The owner may have used the computer while the step waited: then the agent looks again.
        if (s.tookOver) {
          const frame = await screenshot(s);
          s.tookOver = false;
          changed(s);
          const seen = described(frame, true);
          return {
            ...seen,
            text: `Not done: ${seen.text} Then decide this step again.`,
          };
        }
        const frame = s.frame;
        const screen =
          req.at && frame
            ? {
                x: Math.round((req.at.x * frame.screenWidth) / frame.width),
                y: Math.round((req.at.y * frame.screenHeight) / frame.height),
              }
            : null;
        await hub.request(
          { id: s.deviceId, ownerId: s.ownerId },
          'desktop.act',
          req.action(screen),
          DEVICE_TIMEOUT_MS,
        );
        s.last = { ...step, at: new Date().toISOString() };
        if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
        const after = await screenshot(s);
        changed(s);
        const seen = described(after, false);
        return { ...seen, text: `Done: ${req.summary}. ${seen.text}` };
      },
    },
  };
}
