import { useSyncExternalStore } from 'react';

/**
 * Voice (Phase 5 · M21), all in the browser. Preferences are per device (localStorage): which
 * voices exist, and whether the owner wants to talk to it here, differs per computer.
 */

export interface VoicePrefs {
  /** Dictate messages with the microphone. Off until the owner turns it on. */
  input: boolean;
  /** Read new replies aloud. */
  readAloud: boolean;
  /** The chosen on-device voice, or null for the first that fits the language. */
  voiceURI: string | null;
}

const KEY = 'acc.voice';
const DEFAULTS: VoicePrefs = { input: false, readAloud: false, voiceURI: null };
const listeners = new Set<() => void>();
let cached: VoicePrefs | null = null;

export function voicePrefs(): VoicePrefs {
  if (cached) return cached;
  try {
    cached = {
      ...DEFAULTS,
      ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<VoicePrefs>),
    };
  } catch {
    cached = DEFAULTS;
  }
  return cached;
}

export function setVoicePrefs(change: Partial<VoicePrefs>) {
  cached = { ...voicePrefs(), ...change };
  localStorage.setItem(KEY, JSON.stringify(cached));
  for (const fn of listeners) fn();
}

export function useVoicePrefs(): VoicePrefs {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, voicePrefs);
}

const SPEECH: Record<string, string> = { nl: 'nl-NL', de: 'de-DE' };
export const speechLang = (language: string) => SPEECH[language] ?? 'en-US';

// ── Speaking ───────────────────────────────────────────────────────────────────────────────────

/** Reply text as it should sound: no code, markup or long links. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' (code) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '(link)')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/\|/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/^ +| +$/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

/** On-device voices for a language: audio is made on this computer, never sent anywhere. */
export function localVoices(lang: string): SpeechSynthesisVoice[] {
  if (!canSpeak()) return [];
  const prefix = lang.slice(0, 2).toLowerCase();
  return window.speechSynthesis
    .getVoices()
    .filter((v) => v.localService && v.lang.toLowerCase().startsWith(prefix));
}

/** Reads text aloud with an on-device voice; false when there is none for the language. */
export function speak(text: string, lang: string, onEnd?: () => void): boolean {
  if (!canSpeak()) return false;
  const voices = localVoices(lang);
  const chosen = voices.find((v) => v.voiceURI === voicePrefs().voiceURI) ?? voices[0];
  if (!chosen) return false;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(speakableText(text));
  utterance.voice = chosen;
  utterance.lang = chosen.lang;
  if (onEnd) {
    utterance.onend = onEnd;
    utterance.onerror = onEnd;
  }
  window.speechSynthesis.speak(utterance);
  return true;
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel();
}

// ── Listening ──────────────────────────────────────────────────────────────────────────────────

/** The parts of the Web Speech recognition API this app uses. */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

export function recognitionConstructor(): (new () => Recognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Whether this browser can recognise speech on the device (it then never sends the audio). */
export function recognizesLocally(): boolean {
  const Ctor = recognitionConstructor();
  return Ctor !== null && 'processLocally' in Ctor.prototype;
}
