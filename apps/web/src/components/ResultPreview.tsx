import type { ResultDetail, ResultVersion } from '@acc/contracts';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchResultContent } from '../api/results.js';
import { parseCsv } from '../csv.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { lineDiff } from '../lineDiff.js';
import { CodeBlock, Markdown } from './Markdown.js';
import { modelKind } from './visuals/scene.js';
import { Viewer3D } from './visuals/Viewer3D.js';

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const ext = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';

function CsvTable({ text }: { text: string }) {
  const t = useT();
  const { rows, truncated } = parseCsv(text);
  if (rows.length === 0) return <p className="text-sm text-faint">{t('results.emptyTable')}</p>;
  const [head, ...body] = rows;
  return (
    <div
      className="max-w-full overflow-x-auto rounded-lg border border-line"
      data-testid="result-table"
    >
      <table className="w-full border-collapse text-sm">
        <thead className="bg-raised">
          <tr>
            {head!.map((c, i) => (
              <th key={i} className="px-3 py-1.5 text-left font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-1.5 align-top">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {truncated && <p className="px-3 py-1.5 text-xs text-faint">{t('results.firstRows')}</p>}
    </div>
  );
}

/** A file kept by reference: its bytes come from the computer, as blob URLs local to the page. */
function FilePreview({ result, version }: { result: ResultDetail; version: ResultVersion }) {
  const t = useT();
  const errorText = useErrorText();
  const path = version.file?.path ?? '';
  const [state, setState] = useState<{ url?: string; changed?: boolean; error?: unknown }>({});
  const wantsBlob = result.kind === 'image' || result.kind === 'pdf';
  useEffect(() => {
    if (!wantsBlob) return;
    let url: string | undefined;
    let cancelled = false;
    fetchResultContent(result.id, version.version).then(
      ({ bytes, changed }) => {
        if (cancelled) return;
        const type =
          result.kind === 'pdf'
            ? 'application/pdf'
            : (IMAGE_TYPES[ext(path)] ?? 'application/octet-stream');
        url = URL.createObjectURL(new Blob([bytes], { type }));
        setState({ url, changed });
      },
      (error: unknown) => !cancelled && setState({ error }),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [result.id, result.kind, version.version, path, wantsBlob]);

  const changedNote = state.changed && (
    <p className="mb-2 flex items-center gap-1.5 text-xs text-warn" role="note">
      <AlertTriangle className="size-3.5" aria-hidden /> {t('results.changedSince')}
    </p>
  );
  if (result.kind === 'model') {
    const kind = modelKind(path);
    if (!kind) return null;
    return (
      <Viewer3D
        key={`${result.id}/${version.version}`}
        content={{
          kind: 'model',
          model: kind,
          name: path,
          load: async () => {
            const r = await fetchResultContent(result.id, version.version);
            if (r.changed) setState({ changed: true });
            return r.bytes;
          },
        }}
        label={path.split('/').pop() ?? path}
        footer={
          state.changed ? <span className="text-warn">{t('results.changedShort')}</span> : undefined
        }
      />
    );
  }
  if (!wantsBlob) return <p className="text-sm text-muted">{t('results.downloadOnly')}</p>;
  if (state.error)
    return (
      <p className="text-sm text-danger" role="alert">
        {errorText(state.error)}
      </p>
    );
  if (!state.url) return <p className="text-sm text-faint">{t('results.loading')}</p>;
  return (
    <div>
      {changedNote}
      {result.kind === 'image' ? (
        <img
          src={state.url}
          alt={result.title}
          className="max-h-[70vh] max-w-full rounded-lg border border-line"
          data-testid="result-image"
        />
      ) : (
        <iframe
          src={state.url}
          title={result.title}
          className="h-[70vh] w-full rounded-lg border border-line"
          data-testid="result-pdf"
        />
      )}
    </div>
  );
}

/** One version, shown in the way that suits its kind (spec §18). */
export function ResultPreview({
  result,
  version,
}: {
  result: ResultDetail;
  version: ResultVersion;
}) {
  if (version.content === null) return <FilePreview result={result} version={version} />;
  const text = version.content;
  switch (result.kind) {
    case 'table':
      return <CsvTable text={text} />;
    case 'code':
      return <CodeBlock code={text} lang={ext(version.file?.path ?? '') || undefined} />;
    default:
      return <Markdown text={text} className="text-sm leading-relaxed" />;
  }
}

const STYLE = {
  same: 'text-muted',
  added: 'bg-ok/10 text-ok',
  removed: 'bg-danger/10 text-danger',
} as const;
const SIGN = { same: ' ', added: '+', removed: '-' } as const;
const SIGN_LABEL: Record<keyof typeof SIGN, MessageKey> = {
  same: 'results.diff.same',
  added: 'results.diff.added',
  removed: 'results.diff.removed',
};

/** Two versions of a text result, line by line. */
export function ResultCompare({ before, after }: { before: string; after: string }) {
  const t = useT();
  const lines = lineDiff(before, after);
  if (!lines) return <p className="text-xs text-faint">{t('results.tooLarge')}</p>;
  if (lines.every((l) => l.kind === 'same'))
    return <p className="text-xs text-faint">{t('results.same')}</p>;
  return (
    <pre
      data-testid="result-diff"
      className="max-h-[60vh] overflow-auto rounded-lg border border-line bg-bg py-2 font-mono text-xs"
    >
      {lines.map((l, i) => (
        <div key={i} className={`px-3 whitespace-pre-wrap break-words ${STYLE[l.kind]}`}>
          <span aria-label={t(SIGN_LABEL[l.kind])}>{SIGN[l.kind]}</span> {l.text}
        </div>
      ))}
    </pre>
  );
}
