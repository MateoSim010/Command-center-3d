import type { Device, PairingCodeResponse } from '@acc/contracts';
import { Laptop, Mic, MonitorSmartphone } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCreatePairingCode, useDevices, useRemoveDevice } from '../api/devices.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

function Command({ children }: { children: string }) {
  return (
    <pre className="mt-1 overflow-x-auto rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs">
      {children}
    </pre>
  );
}

/** The steps to pair a computer, with a fresh one-time code. */
function PairingSteps({ pairing, onDone }: { pairing: PairingCodeResponse; onDone: () => void }) {
  const t = useT();
  const { language } = usePreferences();
  const expires = new Date(pairing.expiresAt).toLocaleTimeString(language, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div className="mt-3 rounded-lg border border-accent/40 p-4 text-sm" data-testid="pairing">
      <ol className="flex list-decimal flex-col gap-3 pl-5">
        <li>
          {t('devices.step1')}
          <Command>{'pnpm agent allow Vault "C:\\Users\\you\\Documents\\Vault"'}</Command>
        </li>
        <li>
          {t('devices.step2')}
          <Command>{`pnpm agent pair ${window.location.origin} ${pairing.code}`}</Command>
          <p className="mt-1 text-xs text-muted">{t('devices.codeExpires', { time: expires })}</p>
        </li>
        <li>
          {t('devices.step3')}
          <Command>pnpm agent start</Command>
        </li>
      </ol>
      <p className="mt-4 font-medium">{t('devices.voiceTitle')}</p>
      <p className="mt-1 text-xs text-muted">{t('devices.voiceHint')}</p>
      <Command>{`pnpm voice pair ${window.location.origin} ${pairing.code}`}</Command>
      <Command>pnpm voice start</Command>
      <Button variant="ghost" className="mt-3 px-2.5 py-1.5 text-xs" onClick={onDone}>
        {t('devices.done')}
      </Button>
    </div>
  );
}

function DeviceRow({ device }: { device: Device }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const remove = useRemoveDevice();
  const voice = device.kind === 'voice';
  const Icon = voice
    ? Mic
    : device.platform === 'win32' || device.platform === 'darwin'
      ? Laptop
      : MonitorSmartphone;

  return (
    <div className="border-t border-line py-4 first:border-t-0" data-testid="device">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="size-5 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {device.name}
              {voice && (
                <span className="ml-2 text-xs font-normal text-muted">
                  {t('devices.voiceKind')}
                </span>
              )}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
              <span
                className={`size-2 rounded-full ${device.online ? 'bg-accent' : 'bg-faint'}`}
                aria-hidden
              />
              <span data-testid="device-status">
                {device.online ? t('devices.online') : t('devices.offline')}
              </span>
              {!device.online && (
                <span>
                  ·{' '}
                  {device.lastSeenAt
                    ? t('devices.lastSeen', {
                        when: relativeTime(device.lastSeenAt, new Date(), language),
                      })
                    : t('devices.neverSeen')}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {device.online && device.roots.length > 0 && (
            <Link
              to={`/settings/devices/${device.id}`}
              className="rounded-lg border border-line px-2.5 py-1.5 text-xs hover:bg-raised"
            >
              {t('devices.browse')}
            </Link>
          )}
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(t('devices.confirmRemove', { name: device.name }))) {
                remove.mutate(device.id);
              }
            }}
          >
            {t('devices.remove')}
          </Button>
        </div>
      </div>
      <div className="mt-2 pl-8 text-xs">
        {voice ? (
          device.voiceConversationId ? (
            <Link to={`/chats/${device.voiceConversationId}`} className="text-accent">
              {t('devices.voiceConversation')}
            </Link>
          ) : (
            <p className="text-faint">{t('devices.voiceNoConversation')}</p>
          )
        ) : device.online ? (
          <ul aria-label={t('devices.folders')} className="flex flex-col gap-0.5">
            {device.roots.length === 0 && <li className="text-faint">{t('devices.noFolders')}</li>}
            {device.roots.map((r) => (
              <li key={r.name} className="text-muted">
                <span className="text-fg">{r.name}</span> ·{' '}
                <span className="font-mono">{r.path}</span>
                {r.gitWrite && <span className="text-faint"> · {t('devices.gitWrite')}</span>}
                {r.notesWrite && <span className="text-faint"> · {t('devices.notesWrite')}</span>}
              </li>
            ))}
            {device.desktop && <li className="text-faint">{t('devices.desktop')}</li>}
            {device.pc && <li className="text-faint">{t('devices.pc')}</li>}
            {device.mcp.length > 0 && (
              <li className="text-faint">
                {t('devices.mcp', { names: device.mcp.map((x) => x.name).join(', ') })}
              </li>
            )}
            {device.tasks.length > 0 && (
              <li className="text-faint">
                {t('devices.tasks', { names: device.tasks.map((x) => x.name).join(', ') })}
              </li>
            )}
          </ul>
        ) : (
          <p className="text-faint">{t('devices.foldersOffline')}</p>
        )}
      </div>
      <FormError message={errorText(remove.error)} />
    </div>
  );
}

/** Settings card: paired computers running the local agent (spec §10.2). */
export function DevicesCard() {
  const t = useT();
  const errorText = useErrorText();
  const devices = useDevices();
  const createCode = useCreatePairingCode();
  const [pairing, setPairing] = useState<PairingCodeResponse | null>(null);

  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-medium">{t('devices.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('devices.hint')}</p>
        </div>
        {!pairing && (
          <Button
            variant="ghost"
            className="shrink-0 px-3 py-2 text-sm"
            disabled={createCode.isPending}
            onClick={() => createCode.mutate(undefined, { onSuccess: setPairing })}
          >
            {createCode.isPending ? t('devices.creatingCode') : t('devices.pair')}
          </Button>
        )}
      </div>
      <FormError message={errorText(createCode.error ?? devices.error)} />
      {pairing && <PairingSteps pairing={pairing} onDone={() => setPairing(null)} />}
      <div className="mt-2">
        {devices.data?.length === 0 && !pairing && (
          <p className="py-2 text-sm text-faint">{t('devices.none')}</p>
        )}
        {devices.data?.map((d) => (
          <DeviceRow key={d.id} device={d} />
        ))}
      </div>
    </Card>
  );
}
