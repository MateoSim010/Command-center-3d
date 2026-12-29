import { z } from 'zod';
import { agentPlatformSchema } from './devices.js';

/**
 * Voice satellite protocol (TDR 0030): JSON text frames over the WebSocket
 * `/api/v1/voice/connect`. Audio never crosses it: the satellite recognises speech on the
 * owner's computer and sends text; the server answers with text the satellite speaks.
 */

export const VOICE_PROTOCOL_VERSION = 1;

/** Longest spoken request accepted, in characters (about two minutes of speech). */
export const VOICE_UTTERANCE_MAX_LENGTH = 2000;

/** Languages the satellite may report for what it heard (ISO 639-1). */
export const voiceLanguageSchema = z
  .string()
  .regex(/^[a-z]{2}$/)
  .nullable();

/** First frame from the satellite. The server closes the socket if it is late or the token is bad. */
export const voiceHelloSchema = z.object({
  type: z.literal('hello'),
  protocol: z.literal(VOICE_PROTOCOL_VERSION),
  token: z.string().min(32).max(256),
  version: z.string().max(32),
  platform: agentPlatformSchema,
});
export type VoiceHello = z.infer<typeof voiceHelloSchema>;

/** A request the owner spoke, as recognised on their computer. */
export const voiceUtteranceSchema = z.object({
  type: z.literal('utterance'),
  id: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(VOICE_UTTERANCE_MAX_LENGTH),
  /** The language speech recognition detected, when it knows. */
  language: voiceLanguageSchema.default(null),
});
export type VoiceUtterance = z.infer<typeof voiceUtteranceSchema>;

/** Stops the reply to an utterance (the owner said "stop" or pressed the key). */
export const voiceStopSchema = z.object({
  type: z.literal('stop'),
  id: z.string().min(1).max(64),
});

/**
 * Computer actions the satellite may carry out itself (TDR 0031): low risk, from this fixed
 * list only. Volume, media keys, opening an app the owner listed, and locking the screen.
 */
export const PC_ACTIONS = [
  'volume_set',
  'volume_up',
  'volume_down',
  'mute',
  'play_pause',
  'next_track',
  'previous_track',
  'open_app',
  'lock_screen',
] as const;
export const pcActionSchema = z.enum(PC_ACTIONS);
export type PcAction = z.infer<typeof pcActionSchema>;

/** Tells the server, for the audit log, that the satellite carried out a computer action. */
export const voiceActionSchema = z.object({
  type: z.literal('action'),
  action: pcActionSchema,
  ok: z.boolean(),
  /** The app name or volume level; never what else was said. */
  detail: z.string().max(100).nullable().default(null),
});
export type VoiceActionReport = z.infer<typeof voiceActionSchema>;

export const voiceClientFrameSchema = z.discriminatedUnion('type', [
  voiceUtteranceSchema,
  voiceStopSchema,
  voiceActionSchema,
]);
export type VoiceClientFrame = z.infer<typeof voiceClientFrameSchema>;

/** Frames the server sends. `reply.*` frames carry the id of the utterance they answer. */
export const voiceServerFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('welcome'),
    deviceId: z.uuid(),
    deviceName: z.string(),
  }),
  z.object({ type: z.literal('reply.start'), id: z.string(), conversationId: z.uuid() }),
  z.object({ type: z.literal('reply.delta'), id: z.string(), text: z.string() }),
  z.object({
    type: z.literal('reply.done'),
    id: z.string(),
    text: z.string(),
    model: z.string().nullable(),
  }),
  z.object({
    type: z.literal('reply.error'),
    id: z.string(),
    code: z.string(),
    /** Safe to speak or show. */
    message: z.string(),
  }),
  /** Something the server says on its own (M64: the daily briefing); spoken when it is quiet. */
  z.object({
    type: z.literal('announce'),
    id: z.string(),
    text: z.string(),
    language: z.string(),
  }),
]);
export type VoiceServerFrame = z.infer<typeof voiceServerFrameSchema>;

/** Close codes, so the satellite knows whether reconnecting can help. */
export const VOICE_CLOSE = {
  /** Token unknown, device removed, or not a voice satellite: pair again. */
  unauthorized: 4401,
  /** Another connection for the same satellite took over. */
  replaced: 4409,
  /** No hello in time, or a malformed frame. */
  protocolError: 4400,
} as const;
