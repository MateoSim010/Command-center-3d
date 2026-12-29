import { MESSAGE_MAX_LENGTH } from '@acc/contracts';
import { ArrowUp, Mic, MicOff } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { usePreferences, useT } from '../i18n/index.js';
import { usePresence } from '../presence.js';
import {
  type Recognition,
  recognitionConstructor,
  speechLang,
  stopSpeaking,
  useVoicePrefs,
} from '../voice.js';

/** Dictation (M21): fills the text box as the owner speaks; nothing is sent until they send. */
function useDictation(setValue: (v: string) => void, getValue: () => string) {
  const { language } = usePreferences();
  const recognition = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => recognition.current?.stop(), []);

  const start = () => {
    const Ctor = recognitionConstructor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = speechLang(language);
    rec.continuous = true;
    rec.interimResults = true;
    // On-device recognition where the browser offers it: the audio then stays here.
    if ('processLocally' in rec) rec.processLocally = true;
    const before = getValue().trim();
    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i]?.[0]?.transcript ?? '';
      setValue([before, text.trim()].filter(Boolean).join(' '));
    };
    rec.onerror = (e) => setError(e.error);
    rec.onend = () => setListening(false);
    recognition.current = rec;
    setError(null);
    rec.start();
    setListening(true);
  };
  const stop = () => recognition.current?.stop();
  return { listening, error, start, stop };
}

/**
 * Message input. Enter sends, Shift+Enter adds a line. The text is kept if sending fails
 * so nothing the user typed is lost.
 */
export function Composer({
  onSend,
  disabled = false,
  placeholder,
  footer,
  autoFocus = false,
}: {
  onSend: (content: string) => Promise<unknown>;
  disabled?: boolean;
  placeholder?: string | undefined;
  footer?: React.ReactNode;
  autoFocus?: boolean;
}) {
  const t = useT();
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const canSend = !disabled && !sending && value.trim().length > 0;
  const voice = useVoicePrefs();
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  const dictation = useDictation(setValue, () => latest.current);
  usePresence('listening', dictation.listening);
  const canDictate = voice.input && recognitionConstructor() !== null;

  const send = async () => {
    if (!canSend) return;
    dictation.stop();
    // A new message interrupts a reply being read aloud (M50).
    stopSpeaking();
    setSending(true);
    try {
      await onSend(value.trim());
      setValue('');
    } catch {
      // Error is shown by the caller; keep the text for a retry.
    } finally {
      setSending(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <form onSubmit={onSubmit} className="rounded-2xl border border-line bg-surface p-3">
      <label htmlFor="composer" className="sr-only">
        {t('composer.label')}
      </label>
      <textarea
        id="composer"
        rows={3}
        value={value}
        maxLength={MESSAGE_MAX_LENGTH}
        disabled={disabled}
        autoFocus={autoFocus}
        placeholder={placeholder ?? t('composer.placeholder')}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        className="w-full resize-none bg-transparent px-1 text-sm text-fg placeholder:text-faint focus:outline-none disabled:cursor-not-allowed"
      />
      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="min-w-0 text-xs text-faint">
          {dictation.listening ? (
            <span className="text-accent" data-testid="dictation-listening">
              {t('voice.listening')}
            </span>
          ) : dictation.error ? (
            <span className="text-danger">{t('voice.micError', { error: dictation.error })}</span>
          ) : (
            footer
          )}
        </div>
        {canDictate && (
          <button
            type="button"
            disabled={disabled}
            aria-label={dictation.listening ? t('voice.stopDictation') : t('voice.dictate')}
            aria-pressed={dictation.listening}
            onClick={() => {
              if (dictation.listening) dictation.stop();
              else {
                // Talking interrupts a reply being read aloud (M50).
                stopSpeaking();
                dictation.start();
              }
            }}
            className={`rounded-lg p-2 transition-colors ${dictation.listening ? 'bg-accent/20 text-accent' : 'text-muted hover:text-fg'}`}
          >
            {dictation.listening ? (
              <MicOff className="size-4" aria-hidden />
            ) : (
              <Mic className="size-4" aria-hidden />
            )}
          </button>
        )}
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t('composer.send')}
          className="rounded-lg bg-accent p-2 text-bg transition-opacity disabled:opacity-30"
        >
          <ArrowUp className="size-4" aria-hidden />
        </button>
      </div>
    </form>
  );
}
