import type { FileEntry } from '@acc/contracts';
import { Box, ChevronRight, FileText, Folder } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { fetchDeviceFileBytes, useDeviceFile, useDeviceFiles, useDevices } from '../api/devices.js';
import type { ModelInfo } from '../components/visuals/engine.js';
import { modelKind } from '../components/visuals/scene.js';
import { SaveResult } from '../components/SaveResult.js';
import { Viewer3D } from '../components/visuals/Viewer3D.js';
import { FormError } from '../components/ui.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function formatSize(bytes: number, language: string) {
  const units = ['B', 'kB', 'MB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString(language, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

/** Read-only browser for the folders a paired computer's agent allows. */
export function DevicePage() {
  const { id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const devices = useDevices();
  const device = devices.data?.find((d) => d.id === id);
  const [chosenRoot, setRoot] = useState<string | null>(null);
  const root = chosenRoot ?? device?.roots[0]?.name ?? null;
  const [dir, setDir] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const files = useDeviceFiles(id, device?.online ? root : null, dir);
  const model = file ? modelKind(file) : null;
  const content = useDeviceFile(id, device?.online && !model ? root : null, model ? null : file);
  const [info, setInfo] = useState<ModelInfo | null>(null);

  const open = (entry: FileEntry) => {
    if (entry.kind === 'directory') {
      setDir(join(dir, entry.name));
      setFile(null);
    } else setFile(join(dir, entry.name));
  };
  const crumbs = dir ? dir.split('/') : [];

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <Link to="/settings" className="text-xs text-faint hover:text-fg">
        {t('browser.back')}
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">{device?.name ?? t('devices.title')}</h1>
        <p className="mt-1 text-sm text-muted">{t('browser.readOnly')}</p>
      </div>

      {device && !device.online && <p className="text-sm text-muted">{t('browser.offline')}</p>}

      {device?.online && root && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="device-root" className="text-muted">
              {t('browser.folder')}
            </label>
            <select
              id="device-root"
              value={root}
              onChange={(e) => {
                setRoot(e.target.value);
                setDir('');
                setFile(null);
              }}
              className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm focus:border-accent focus:outline-none"
            >
              {device.roots.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
            <nav
              aria-label={t('browser.path')}
              className="flex flex-wrap items-center gap-1 text-muted"
            >
              <button type="button" className="hover:text-fg" onClick={() => setDir('')}>
                {root}
              </button>
              {crumbs.map((c, i) => (
                <span key={i} className="flex items-center gap-1">
                  <ChevronRight className="size-3.5" aria-hidden />
                  <button
                    type="button"
                    className="hover:text-fg"
                    onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))}
                  >
                    {c}
                  </button>
                </span>
              ))}
            </nav>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <ul
              aria-label={t('browser.files', { path: dir || root })}
              className="flex max-h-[60vh] flex-col overflow-y-auto rounded-xl border border-line"
            >
              {files.data?.entries.length === 0 && (
                <li className="px-3 py-2 text-sm text-faint">{t('browser.empty')}</li>
              )}
              {files.data?.entries.map((e) => {
                const path = join(dir, e.name);
                return (
                  <li key={e.name}>
                    <button
                      type="button"
                      onClick={() => open(e)}
                      aria-current={file === path ? 'true' : undefined}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-raised ${
                        file === path ? 'bg-raised' : ''
                      }`}
                    >
                      {e.kind === 'directory' ? (
                        <Folder className="size-4 shrink-0 text-accent" aria-hidden />
                      ) : modelKind(e.name) ? (
                        <Box className="size-4 shrink-0 text-accent" aria-hidden />
                      ) : (
                        <FileText className="size-4 shrink-0 text-muted" aria-hidden />
                      )}
                      <span className="min-w-0 flex-1 truncate">{e.name}</span>
                      {e.kind === 'file' && (
                        <span className="shrink-0 text-xs text-faint">
                          {formatSize(e.size, language)}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>

            <section aria-label={file ?? t('browser.chooseFile')} className="min-w-0">
              {file !== null && root && (
                <SaveResult
                  key={`${root}/${file}`}
                  className="mb-2"
                  source={{ type: 'file', deviceId: id, root, path: file }}
                />
              )}
              {file === null ? (
                <p className="text-sm text-faint">{t('browser.chooseFile')}</p>
              ) : model && root ? (
                <Viewer3D
                  key={`${root}/${file}`}
                  content={{
                    kind: 'model',
                    model,
                    name: file,
                    load: () => {
                      setInfo(null);
                      return fetchDeviceFileBytes(id, root, file);
                    },
                  }}
                  label={file.split('/').pop() ?? file}
                  onInfo={setInfo}
                  footer={
                    info && (
                      <span data-testid="model-info">
                        {t('viewer.info', {
                          triangles: info.triangles.toLocaleString(language),
                          size: info.size
                            .map((v) => v.toLocaleString(language, { maximumFractionDigits: 2 }))
                            .join(' × '),
                        })}
                      </span>
                    )
                  }
                />
              ) : content.isPending ? (
                <p className="text-sm text-faint">{t('browser.loading')}</p>
              ) : (
                content.data && (
                  <pre
                    data-testid="file-content"
                    className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-bg p-4 font-mono text-xs"
                  >
                    {content.data.content}
                  </pre>
                )
              )}
              <FormError message={errorText(content.error)} />
            </section>
          </div>
          <FormError message={errorText(files.error)} />
        </>
      )}
      <FormError message={errorText(devices.error)} />
    </div>
  );
}
