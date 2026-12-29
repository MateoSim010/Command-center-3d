import {
  LANGUAGES,
  type Language,
  MAX_PERSONA_NOTES,
  type Personality,
  PERSONALITIES,
  type Theme,
  THEMES,
  type User,
} from '@acc/contracts';
import { Activity, ScrollText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useLogout } from '../api/auth.js';
import { useSettings, useUpdateSettings } from '../api/settings.js';
import { useHealth } from '../components/HealthIndicator.js';
import { BackupsCard } from '../components/BackupsCard.js';
import { SelfChangeCard } from '../components/SelfChangeCard.js';
import { DevicesCard } from '../components/DevicesCard.js';
import { DailyBriefingCard } from '../components/DailyBriefingCard.js';
import { NotifyKindsCard } from '../components/NotifyKindsCard.js';
import { PluginsCard } from '../components/PluginsCard.js';
import { PushCard } from '../components/PushCard.js';
import { QuietHoursCard } from '../components/QuietHoursCard.js';
import { TokensCard } from '../components/TokensCard.js';
import { ProvidersCard } from '../components/ProvidersCard.js';
import { SemanticSearchCard } from '../components/SemanticSearchCard.js';
import { UsageCard } from '../components/UsageCard.js';
import { notificationsSupported, setNotifications, useNotificationsEnabled } from '../notify.js';
import { Button, Card, FormError, TextField } from '../components/ui.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { type HomeMode, setHomeMode, useHomeMode } from '../homePreference.js';
import { setOrbMode, useOrbMode } from '../orbPreference.js';
import {
  canSpeak,
  localVoices,
  recognitionConstructor,
  recognizesLocally,
  setVoicePrefs,
  speak,
  speechLang,
  useVoicePrefs,
} from '../voice.js';

const ORB_MODES = ['3d', 'simple'] as const;
const HOME_MODES = ['spatial', 'flat'] as const satisfies readonly HomeMode[];

function Row({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line py-3 first:border-t-0">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-sm" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

const THEME_LABEL: Record<Theme, MessageKey> = {
  dark: 'settings.themeDark',
  light: 'settings.themeLight',
  system: 'settings.themeSystem',
};
/** Language names are shown in their own language so they can always be found. */
const LANGUAGE_NAME: Record<Language, string> = {
  en: 'English',
  nl: 'Nederlands',
  de: 'Deutsch',
};

/** A row of mutually exclusive choices (radio buttons styled as a segmented control). */
function Segmented<T extends string>({
  name,
  legend,
  options,
  value,
  label,
  onChange,
}: {
  name: string;
  legend: string;
  options: readonly T[];
  value: T;
  label: (option: T) => string;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex items-center justify-between gap-4 border-t border-line py-3 first:border-t-0">
      <legend className="float-left text-sm text-muted">{legend}</legend>
      <div className="flex rounded-lg border border-line p-0.5">
        {options.map((o) => (
          <label
            key={o}
            className={`cursor-pointer rounded-md px-3 py-1 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
              o === value ? 'bg-raised text-fg' : 'text-muted hover:text-fg'
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o}
              checked={o === value}
              onChange={() => onChange(o)}
              className="sr-only"
            />
            {label(o)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AppearanceCard() {
  const t = useT();
  const errorText = useErrorText();
  const { theme, language, setTheme, setLanguage } = usePreferences();
  const update = useUpdateSettings();
  const orbMode = useOrbMode();
  const homeMode = useHomeMode();

  // Apply immediately; the server copy follows (and is re-applied on the next sign-in).
  const chooseTheme = (next: Theme) => {
    setTheme(next);
    update.mutate({ theme: next });
  };
  const chooseLanguage = (next: Language) => {
    setLanguage(next);
    update.mutate({ language: next });
  };

  return (
    <Card>
      <h2 className="mb-2 font-medium">{t('settings.appearance')}</h2>
      <Segmented
        name="theme"
        legend={t('settings.theme')}
        options={THEMES}
        value={theme}
        label={(o) => t(THEME_LABEL[o])}
        onChange={chooseTheme}
      />
      <Segmented
        name="language"
        legend={t('settings.language')}
        options={LANGUAGES}
        value={language}
        label={(o) => LANGUAGE_NAME[o]}
        onChange={chooseLanguage}
      />
      {language === 'de' && <p className="text-xs text-faint">{t('settings.languageVoice')}</p>}
      <Segmented
        name="orb"
        legend={t('orb.setting')}
        options={ORB_MODES}
        value={orbMode}
        label={(o) => t(o === '3d' ? 'orb.mode.3d' : 'orb.mode.simple')}
        onChange={setOrbMode}
      />
      <p className="text-xs text-faint">{t('orb.settingHint')}</p>
      <Segmented
        name="home"
        legend={t('home.view.setting')}
        options={HOME_MODES}
        value={homeMode}
        label={(o) => t(o === 'spatial' ? 'home.view.spatial' : 'home.view.flat')}
        onChange={setHomeMode}
      />
      <p className="text-xs text-faint">{t('home.view.hint')}</p>
      <FormError message={errorText(update.error)} />
    </Card>
  );
}

const PERSONALITY_LABEL: Record<Personality, MessageKey> = {
  butler: 'persona.butler',
  friendly: 'persona.friendly',
  plain: 'persona.plain',
};
const PERSONALITY_HINT: Record<Personality, MessageKey> = {
  butler: 'persona.butlerHint',
  friendly: 'persona.friendlyHint',
  plain: 'persona.plainHint',
};

/**
 * The assistant (M49): its name, its personality and the owner's own words on how it talks.
 * Used for every chat and voice reply; it changes the tone, never what it may do.
 */
function AssistantCard() {
  const t = useT();
  const errorText = useErrorText();
  const settings = useSettings().data;
  const update = useUpdateSettings();
  const [name, setName] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  // Shown at once; the server copy follows.
  const [chosen, setChosen] = useState<Personality | null>(null);
  if (!settings) return null;
  const personality = chosen ?? settings.personality;
  const nameValue = name ?? settings.assistantName;
  const notesValue = notes ?? settings.personaNotes;
  const dirty =
    (nameValue.trim() !== settings.assistantName && nameValue.trim().length > 0) ||
    notesValue.trim() !== settings.personaNotes;
  const save = () =>
    update.mutate(
      {
        ...(nameValue.trim() && { assistantName: nameValue.trim() }),
        personaNotes: notesValue.trim(),
      },
      {
        onSuccess: () => {
          setName(null);
          setNotes(null);
        },
      },
    );
  return (
    <Card>
      <h2 className="font-medium">{t('persona.title')}</h2>
      <p className="mt-1 text-sm text-muted">{t('persona.intro')}</p>
      <div className="mt-3 flex flex-col gap-3">
        <TextField
          label={t('persona.name')}
          value={nameValue}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
        />
        <Segmented
          name="personality"
          legend={t('persona.personality')}
          options={PERSONALITIES}
          value={personality}
          label={(o) => t(PERSONALITY_LABEL[o])}
          onChange={(next) => {
            setChosen(next);
            update.mutate({ personality: next });
          }}
        />
        <p className="-mt-2 text-xs text-faint" data-testid="persona-hint">
          {t(PERSONALITY_HINT[personality])}
        </p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="persona-notes" className="text-sm text-muted">
            {t('persona.notes')}
          </label>
          <textarea
            id="persona-notes"
            rows={3}
            maxLength={MAX_PERSONA_NOTES}
            value={notesValue}
            placeholder={t('persona.notesPlaceholder')}
            onChange={(e) => setNotes(e.target.value)}
            className="rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg placeholder:text-faint focus:border-accent focus:outline-none"
          />
          <p className="text-xs text-faint">{t('persona.notesHint')}</p>
        </div>
        <div>
          <Button onClick={save} disabled={!dirty || update.isPending}>
            {t('persona.save')}
          </Button>
        </div>
        <label className="flex items-start gap-3 border-t border-line pt-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={settings.autoStartPlans}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ autoStartPlans: e.target.checked })}
          />
          <span>
            {t('tasks.autoStart')}
            <span className="block text-xs text-faint">{t('tasks.autoStartHint')}</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={settings.useMemory}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ useMemory: e.target.checked })}
          />
          <span>
            {t('memory.use')}
            <span className="block text-xs text-faint">{t('memory.useHint')}</span>
          </span>
        </label>
        <FormError message={errorText(update.error)} />
      </div>
    </Card>
  );
}

/** Voice on this device (M21): dictation is opt-in; replies are read by on-device voices only. */
function VoiceCard() {
  const t = useT();
  const { language } = usePreferences();
  const prefs = useVoicePrefs();
  const [voices, setVoices] = useState(() => localVoices(speechLang(language)));
  useEffect(() => {
    if (!canSpeak()) return;
    const update = () => setVoices(localVoices(speechLang(language)));
    update();
    window.speechSynthesis.addEventListener('voiceschanged', update);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', update);
  }, [language]);
  const canListen = recognitionConstructor() !== null;
  return (
    <Card>
      <h2 className="font-medium">{t('voice.title')}</h2>
      <p className="mt-1 text-xs text-muted">{t('voice.intro')}</p>
      <label className="mt-4 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={prefs.input}
          disabled={!canListen}
          onChange={(e) => setVoicePrefs({ input: e.target.checked })}
        />
        <span>
          {t('voice.inputLabel')}
          <span className="block text-xs text-faint">
            {!canListen
              ? t('voice.inputUnsupported')
              : recognizesLocally()
                ? t('voice.inputLocal')
                : t('voice.inputOnline')}
          </span>
        </span>
      </label>
      <label className="mt-3 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={prefs.readAloud}
          disabled={voices.length === 0}
          onChange={(e) => setVoicePrefs({ readAloud: e.target.checked })}
        />
        <span>
          {t('voice.readLabel')}
          <span className="block text-xs text-faint">
            {voices.length === 0 ? t('voice.noVoices') : t('voice.readHint')}
          </span>
        </span>
      </label>
      {voices.length > 0 && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1.5 text-sm text-muted">
            {t('voice.voice')}
            <select
              className="rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg"
              value={prefs.voiceURI ?? ''}
              onChange={(e) => setVoicePrefs({ voiceURI: e.target.value || null })}
            >
              <option value="">{t('voice.voiceAuto')}</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <Button variant="ghost" onClick={() => speak(t('voice.sample'), speechLang(language))}>
            {t('voice.test')}
          </Button>
        </div>
      )}
    </Card>
  );
}

/** This device (Phase 5 · M28): notifications and installing the app. */
function DeviceCard() {
  const t = useT();
  const on = useNotificationsEnabled();
  const [denied, setDenied] = useState(false);
  const supported = notificationsSupported();
  return (
    <Card>
      <h2 className="font-medium">{t('device.title')}</h2>
      <p className="mt-1 text-xs text-muted">{t('device.intro')}</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm">{t('device.notifications')}</p>
          <p className="text-xs text-faint">
            {supported ? t('device.notificationsHint') : t('device.notificationsUnsupported')}
          </p>
          {denied && (
            <p role="alert" className="mt-1 text-xs text-warn">
              {t('device.notificationsDenied')}
            </p>
          )}
        </div>
        <Button
          variant={on ? 'ghost' : 'primary'}
          disabled={!supported}
          data-testid="device-notifications"
          onClick={() => {
            setDenied(false);
            void setNotifications(!on).then((result) => {
              if (!on && !result) setDenied(true);
            });
          }}
        >
          {on ? t('device.notificationsOff') : t('device.notificationsOn')}
        </Button>
      </div>
      <p className="mt-4 text-xs text-faint">{t('device.install')}</p>
    </Card>
  );
}

export function SettingsPage({ user }: { user: User }) {
  const t = useT();
  const { language } = usePreferences();
  const logout = useLogout();
  const { data: health } = useHealth();
  const db = health?.kind === 'ok' ? health.health.components.database : null;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-2xl font-semibold">{t('settings.title')}</h1>

      <Card>
        <h2 className="mb-2 font-medium">{t('settings.account')}</h2>
        <Row label={t('settings.name')} value={user.displayName} />
        <Row label={t('settings.email')} value={user.email} />
        <Row
          label={t('settings.memberSince')}
          value={new Date(user.createdAt).toLocaleDateString(language)}
        />
        <div className="pt-3">
          <Button variant="ghost" onClick={() => logout.mutate()} disabled={logout.isPending}>
            {t('nav.signOut')}
          </Button>
        </div>
      </Card>

      <AppearanceCard />
      <AssistantCard />
      <VoiceCard />
      <DeviceCard />
      <PushCard />
      <NotifyKindsCard />
      <QuietHoursCard />
      <DailyBriefingCard />

      <ProvidersCard />

      <SemanticSearchCard />

      <UsageCard />

      <DevicesCard />

      <SelfChangeCard />

      <BackupsCard />

      <TokensCard />

      <PluginsCard />

      <Card>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-medium">{t('system.title')}</h2>
            <p className="mt-1 text-sm text-muted">{t('system.settingsHint')}</p>
          </div>
          <Link
            to="/settings/system"
            className="flex shrink-0 items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:bg-raised"
          >
            <Activity className="size-4" aria-hidden />
            {t('system.open')}
          </Link>
        </div>
      </Card>

      <Card>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-medium">{t('settings.auditLog')}</h2>
            <p className="mt-1 text-sm text-muted">{t('settings.auditLogHint')}</p>
          </div>
          <Link
            to="/settings/audit"
            className="flex shrink-0 items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:bg-raised"
          >
            <ScrollText className="size-4" aria-hidden />
            {t('settings.openAuditLog')}
          </Link>
        </div>
      </Card>

      <Card>
        <h2 className="mb-2 font-medium">{t('settings.system')}</h2>
        <Row
          label={t('settings.api')}
          testId="status-api"
          value={
            health === undefined
              ? t('settings.checking')
              : health.kind === 'ok'
                ? `OK · v${health.health.version}`
                : t('settings.unreachable')
          }
        />
        <Row
          label={t('settings.database')}
          testId="status-database"
          value={
            db === null
              ? '—'
              : db.status === 'ok'
                ? `OK · ${db.latencyMs ?? '?'} ms`
                : t('settings.unavailable')
          }
        />
      </Card>
    </div>
  );
}
