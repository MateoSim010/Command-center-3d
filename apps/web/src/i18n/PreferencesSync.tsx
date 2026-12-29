import { useEffect } from 'react';
import { useSettings } from '../api/settings.js';
import { usePreferences } from './index.js';

/** Applies the signed-in user's stored language and theme. Renders nothing. */
export function PreferencesSync() {
  const { data } = useSettings();
  const { setLanguage, setTheme } = usePreferences();
  useEffect(() => {
    if (!data) return;
    setLanguage(data.language);
    setTheme(data.theme);
  }, [data, setLanguage, setTheme]);
  return null;
}
