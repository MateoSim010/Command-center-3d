import {
  type ChatStreamEvent,
  computerBlocks,
  type Message,
  mayActOnReply,
  type VoiceActionReport,
  type VoiceUtterance,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { AuditService } from '../audit/service.js';
import type { Responder } from '../chat/responder.js';
import type { ConversationsService, ReplyStore } from '../conversations/service.js';
import type { PcService } from '../pc/service.js';
import type { AuthenticatedDevice } from '../devices/hub.js';
import type { VoiceCommands } from './commands.js';
import {
  asLanguage,
  confirmation,
  looksLikeAction,
  phrases,
  statusQuestion,
  webRequest,
} from './intents.js';

const { devices, conversations } = schema;

/**
 * Instructions for spoken replies. The answer is read aloud, so it stays short and plain. The
 * text came from speech recognition, so it may contain mistakes.
 */
export const VOICE_SYSTEM_PROMPT = [
  "You are the voice of the user's personal AI Command Center; your reply is read aloud.",
  'Answer in the language the user speaks.',
  'Keep it short: one to three sentences, unless the user asks for more.',
  'Use plain spoken sentences: no Markdown, lists, tables, code, links or emoji.',
  'The request was recognised from speech and may contain mistakes; if it is unclear, ask one short question.',
  'If you cannot do something, say so briefly.',
  'When the user asks you to do something on their computer (open an app, a folder, a website or a window, or change the volume or music), add one ```computer block with JSON {"action":"open_app"|"open_folder"|"open_website"|"focus_window"|"volume_set"|"volume_up"|"volume_down"|"mute"|"play_pause"|"next_track"|"previous_track","target":"...","value":0-100}, or an array of up to five; it is not read aloud and runs at once. Then say in a few words what you are doing.',
].join(' ');

/** Names the language speech recognition heard, so the reply matches it. */
export function voiceSystemPrompt(language: string | null): string {
  return language
    ? `${VOICE_SYSTEM_PROMPT} Speech recognition heard the language "${language}".`
    : VOICE_SYSTEM_PROMPT;
}

export type VoiceService = ReturnType<typeof createVoiceService>;

/**
 * Spoken requests from voice satellites (TDR 0030). Each satellite has its own conversation in
 * the inbox, so everything said and answered can be read, continued and audited in the app.
 */
export function createVoiceService(deps: {
  db: Database;
  audit: AuditService;
  conversations: ConversationsService;
  responder: Responder;
  replies: ReplyStore;
  /** Spoken commands (TDR 0031); without them every request is answered like a chat message. */
  commands?: VoiceCommands;
  /** Quick actions on the owner's computer (M51), run from a ```computer block in a reply. */
  pc?: PcService;
}) {
  const { db, audit } = deps;

  /** The satellite's conversation; a new one when it has none, or it was archived or deleted. */
  async function conversationFor(device: AuthenticatedDevice): Promise<string> {
    const [row] = await db
      .select({ conversationId: conversations.id })
      .from(devices)
      .innerJoin(conversations, eq(conversations.id, devices.voiceConversationId))
      .where(
        and(
          eq(devices.id, device.id),
          eq(conversations.ownerId, device.ownerId),
          isNull(conversations.archivedAt),
        ),
      )
      .limit(1);
    if (row) return row.conversationId;
    const created = await deps.conversations.create(device.ownerId, {
      title: `Voice · ${device.name}`,
    });
    await db
      .update(devices)
      .set({ voiceConversationId: created.id })
      .where(eq(devices.id, device.id));
    return created.id;
  }

  return {
    conversationFor,

    /** A computer action the satellite carried out on its own (TDR 0031): audited only. */
    async recordAction(device: AuthenticatedDevice, report: VoiceActionReport): Promise<void> {
      await audit.record({
        actorType: 'user',
        actorId: device.ownerId,
        action: 'voice.pc_action',
        targetType: 'device',
        targetId: device.id,
        metadata: {
          device: device.name,
          pcAction: report.action,
          ok: report.ok,
          detail: report.detail,
        },
      });
    },

    /**
     * Stores what the owner said and answers it like a chat message, with spoken-reply
     * instructions. Throws before `start` when no reply can begin (no provider, budget, …).
     */
    async handleUtterance(input: {
      device: AuthenticatedDevice;
      utterance: VoiceUtterance;
      signal: AbortSignal;
      onEvent: (event: ChatStreamEvent) => void;
      log: FastifyBaseLogger;
    }): Promise<Message> {
      const { device, utterance } = input;
      const conversationId = await conversationFor(device);
      await deps.conversations.addUserMessage(device.ownerId, conversationId, {
        content: utterance.text,
      });
      // What was said is in the conversation; the log records that a device spoke, not what.
      await audit.record({
        actorType: 'user',
        actorId: device.ownerId,
        action: 'voice.utterance',
        targetType: 'device',
        targetId: device.id,
        metadata: {
          device: device.name,
          conversationId,
          characters: utterance.text.length,
          language: utterance.language,
        },
      });
      // Answers that no model writes are stored in the conversation too, then spoken.
      const speak = async (text: string): Promise<Message> => {
        const message = await deps.replies.note(conversationId, text);
        input.onEvent({ type: 'start', message });
        input.onEvent({ type: 'delta', text });
        input.onEvent({ type: 'done', message });
        return message;
      };
      const commands = deps.commands;
      if (commands) {
        const language = asLanguage(utterance.language);
        const say = phrases(language);
        // A "yes" or "no" to the question Jarvis just asked.
        if (commands.has(device.id)) {
          const answer = confirmation(utterance.text);
          const action = commands.take(device.id);
          if (action && answer !== null) {
            return speak(answer ? await commands.execute(device, action, language) : say.cancelled);
          }
          // Anything else drops the question and is handled as a new request.
        }
        const status = statusQuestion(utterance.text);
        if (status) {
          const counts = await commands.status(device.ownerId, status.project);
          if (counts) return speak(say.status(counts));
        }
        if (looksLikeAction(utterance.text) && !webRequest(utterance.text)) {
          const choice = await commands.choose(device, utterance.text, language);
          if (choice && 'say' in choice) return speak(choice.say);
          if (choice) {
            commands.propose(device.id, choice.action);
            return speak(commands.question(choice.action, language));
          }
        }
      }
      const reply = await deps.responder.respond({
        ownerId: device.ownerId,
        conversationId,
        useNotes: true,
        system: voiceSystemPrompt(utterance.language),
        source: 'voice',
        spoken: true,
        // "Search the web for …", "zoek op internet …": straight to a web answer (M46).
        web: webRequest(utterance.text),
        signal: input.signal,
        onEvent: input.onEvent,
        log: input.log,
      });
      // Actions the reply asked for run at once, as the owner chose (M51); each is audited.
      if (deps.pc && reply.status === 'complete' && mayActOnReply(reply)) {
        for (const action of computerBlocks(reply.content)) {
          try {
            await deps.pc.act(device.ownerId, action, { source: 'voice' });
          } catch (err) {
            input.log.warn({ err, action: action.action }, 'quick action from voice failed');
            break;
          }
        }
      }
      return reply;
    },
  };
}
