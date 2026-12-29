import { type Language, LANGUAGES, type Theme } from '@acc/contracts';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { ApiRequestError } from '../api/client.js';
import { de } from './de.js';
import { en, type MessageKey } from './en.js';
import { nl } from './nl.js';

/**
 * UI language and theme (spec §5.1, §5.3). Signed-in users' choices come from the server
 * (see PreferencesSync); they are also kept in localStorage so the right language and theme
 * show before sign-in and without a flash on reload (index.html applies the theme early).
 */

const DICTIONARIES: Record<Language, Record<MessageKey, string>> = { en, nl, de };
const LANGUAGE_KEY = 'acc.language';
const THEME_KEY = 'acc.theme';

export type Vars = Record<string, string | number>;

/** Replaces {name} placeholders. Exported for tests. */
export function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) =>
    name in vars ? String(vars[name]) : m,
  );
}

export function translate(language: Language, key: MessageKey, vars?: Vars): string {
  return interpolate(DICTIONARIES[language][key], vars);
}

function initialLanguage(): Language {
  const stored = localStorage.getItem(LANGUAGE_KEY);
  const browser = navigator.language.toLowerCase().split('-')[0];
  return LANGUAGES.find((l) => l === stored) ?? LANGUAGES.find((l) => l === browser) ?? 'en';
}

function initialTheme(): Theme {
  const stored = localStorage.getItem(THEME_KEY);
  return stored === 'light' || stored === 'system' || stored === 'dark' ? stored : 'dark';
}

interface Preferences {
  language: Language;
  theme: Theme;
  setLanguage: (language: Language) => void;
  setTheme: (theme: Theme) => void;
}

const PreferencesContext = createContext<Preferences | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);
  const [theme, setThemeState] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.documentElement.lang = language;
    localStorage.setItem(LANGUAGE_KEY, language);
  }, [language]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const setLanguage = useCallback((l: Language) => setLanguageState(l), []);
  const setTheme = useCallback((t: Theme) => setThemeState(t), []);
  const value = useMemo(
    () => ({ language, theme, setLanguage, setTheme }),
    [language, theme, setLanguage, setTheme],
  );
  return <PreferencesContext value={value}>{children}</PreferencesContext>;
}

export function usePreferences(): Preferences {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used inside PreferencesProvider');
  return ctx;
}

/** The translate function for the current language. */
export function useT() {
  const { language } = usePreferences();
  return useCallback((key: MessageKey, vars?: Vars) => translate(language, key, vars), [language]);
}

/**
 * Text for an error shown to the user. The server's messages are English (and some carry
 * details such as amounts), so English uses them as-is; other languages use a translation
 * of the error code when there is one.
 */
export function useErrorText() {
  const { language } = usePreferences();
  return useCallback(
    (error: unknown): string | null => {
      if (error === null || error === undefined) return null;
      if (error instanceof ApiRequestError || isCodedError(error)) {
        const key = `error.${error.code}` as MessageKey;
        if (language !== 'en' && key in en) return translate(language, key);
        return error.message;
      }
      return translate(language, 'error.unknown');
    },
    [language],
  );
}

function isCodedError(e: unknown): e is { code: string; message: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { code?: unknown }).code === 'string' &&
    typeof (e as { message?: unknown }).message === 'string'
  );
}

export type { MessageKey };
