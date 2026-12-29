import { lexer, type Token, type Tokens } from 'marked';
import { Check, Copy } from 'lucide-react';
import { Fragment, type ReactNode, useMemo, useState } from 'react';
import { useT } from '../i18n/index.js';
import { highlight } from './highlight.js';
import { Chart } from './visuals/Chart.js';
import { Diagram } from './visuals/Diagram.js';
import { parseSpace, type SpaceSpec } from '../spatial/spaces.js';
import {
  type ComputerAction,
  parseComputerBlock,
  type ChangeRequest,
  parseChangeBlock,
  parseScreenBlock,
  type ScreenTask,
} from '@acc/contracts';
import { parseScene } from './visuals/scene.js';
import { parseChart, parseDiagram } from './visuals/specs.js';
import { Viewer3D } from './visuals/Viewer3D.js';

/**
 * Rich replies (Phase 7 · M42, TDR 0048): Markdown from the AI shown as headings, lists, tables,
 * code and choice buttons. `marked` only splits the text into tokens; every element is made here
 * by React, so no HTML from a reply ever reaches the page. Raw HTML shows as text, links work
 * only for http(s) and mailto, and pictures are not loaded (a reply cannot make the browser
 * contact another site), they show as a link.
 */

export const MAX_CHOICES = 6;

export interface Choices {
  question: string | null;
  options: string[];
}

/** A ```choices block: an optional question line, then one "- option" per line. */
export function parseChoices(text: string): Choices | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const options: string[] = [];
  const question: string[] = [];
  for (const line of lines) {
    const m = /^[-*]\s+(.+)$/.exec(line);
    if (m) options.push(m[1]!.slice(0, 200));
    else if (options.length === 0) question.push(line);
  }
  if (options.length < 2) return null;
  return {
    question: question.join(' ') || null,
    options: [...new Set(options)].slice(0, MAX_CHOICES),
  };
}

export function safeHref(href: string): string | null {
  const h = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(h) ? h : null;
}

function tokens(text: string): Token[] {
  try {
    return lexer(text, { gfm: true });
  } catch {
    return [{ type: 'paragraph', raw: text, text, tokens: [{ type: 'text', raw: text, text }] }];
  }
}

/** The text a reply reads aloud: words only, no Markdown signs or code. */
export function plainText(text: string): string {
  const out: string[] = [];
  const walk = (list: Token[] | undefined) => {
    for (const tok of list ?? []) {
      switch (tok.type) {
        case 'code': {
          const c = tok as Tokens.Code;
          const choices = c.lang === 'choices' ? parseChoices(c.text) : null;
          if (choices) out.push([choices.question, ...choices.options].filter(Boolean).join('. '));
          if (c.lang === 'chart') {
            const chart = parseChart(c.text);
            if (chart?.title) out.push(chart.title);
          }
          if (c.lang === 'scene') {
            const scene = parseScene(c.text);
            if (scene?.title) out.push(scene.title);
          }
          break;
        }
        case 'table': {
          const tb = tok as Tokens.Table;
          for (const row of [tb.header, ...tb.rows]) walk(row.flatMap((c) => c.tokens));
          break;
        }
        case 'list':
          for (const item of (tok as Tokens.List).items) walk(item.tokens);
          break;
        case 'codespan':
        case 'escape':
          out.push((tok as Tokens.Codespan).text);
          break;
        case 'text':
          if ((tok as Tokens.Text).tokens) walk((tok as Tokens.Text).tokens);
          else out.push((tok as Tokens.Text).text);
          break;
        case 'html':
          break;
        default:
          if ('tokens' in tok && tok.tokens) walk(tok.tokens);
      }
      if (['paragraph', 'heading', 'list_item', 'code', 'blockquote'].includes(tok.type)) {
        out.push('\n');
      }
    }
  };
  walk(tokens(text));
  return out
    .join('')
    .replace(/[ \t]*\n[\s\n]*/g, '\n')
    .trim();
}

export function CodeBlock({ code, lang }: { code: string; lang: string | undefined }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const language = lang?.split(/\s/)[0]?.toLowerCase() || '';
  const parts = useMemo(() => highlight(code, language), [code, language]);
  return (
    <figure
      className="my-2 overflow-hidden rounded-lg border border-line bg-bg"
      data-testid="md-code"
    >
      <figcaption className="flex items-center justify-between gap-2 border-b border-line px-3 py-1 text-xs text-faint">
        <span>{language || t('md.code')}</span>
        <button
          type="button"
          className="flex items-center gap-1 hover:text-muted"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(code)
              .then(() => setCopied(true))
              .catch(() => {})
          }
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
          {t(copied ? 'md.copied' : 'md.copy')}
        </button>
      </figcaption>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
        <code>
          {parts.map((p, i) =>
            p.kind ? (
              <span key={i} className={`hl-${p.kind}`}>
                {p.text}
              </span>
            ) : (
              <Fragment key={i}>{p.text}</Fragment>
            ),
          )}
        </code>
      </pre>
    </figure>
  );
}

function ChoiceButtons({
  choices,
  onChoose,
}: {
  choices: Choices;
  onChoose: ((option: string) => void) | undefined;
}) {
  const t = useT();
  return (
    <div
      className="my-2 flex flex-col gap-2"
      role="group"
      aria-label={choices.question ?? t('md.choices')}
    >
      {choices.question && <p className="text-sm">{choices.question}</p>}
      <div className="flex flex-wrap gap-2">
        {choices.options.map((o) => (
          <button
            key={o}
            type="button"
            disabled={!onChoose}
            onClick={() => onChoose?.(o)}
            className="max-w-full break-words rounded-full border border-line px-3 py-1 text-left text-sm hover:border-accent hover:bg-raised disabled:cursor-default disabled:opacity-60 disabled:hover:border-line disabled:hover:bg-transparent"
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}

function Scene3D({ spec }: { spec: NonNullable<ReturnType<typeof parseScene>> }) {
  const t = useT();
  return <Viewer3D content={{ kind: 'scene', spec }} label={spec.title ?? t('viewer.scene')} />;
}

interface Ctx {
  onChoose: ((option: string) => void) | undefined;
  /** The reply is still being written: an unfinished last block shows a placeholder. */
  streaming: boolean;
  last: Token | undefined;
  /** How a ```space block shows here (M48): a button in the world, a link in the chat. */
  space: ((spec: SpaceSpec) => ReactNode) | undefined;
  /** How a ```computer block shows (M51); nothing while streaming or without it. */
  computer: ((actions: ComputerAction[], index: number) => ReactNode) | undefined;
  /** Counts computer blocks, so each has its own key. */
  computerCount: { n: number };
  /** How a ```screen block shows (M52); nothing while streaming or without it. */
  screen: ((spec: ScreenTask, index: number) => ReactNode) | undefined;
  screenCount: { n: number };
  /** How a ```change block shows (M53); nothing while streaming or without it. */
  change: ((spec: ChangeRequest, index: number) => ReactNode) | undefined;
  changeCount: { n: number };
}

const VISUAL_LANGS = new Set(['chart', 'diagram', 'scene']);

function Drawing() {
  const t = useT();
  return (
    <p className="my-2 rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-faint">
      {t('visual.drawing')}
    </p>
  );
}

function Unreadable({ code, lang }: { code: string; lang: string }) {
  const t = useT();
  return (
    <div>
      <p className="mt-2 text-xs text-faint">{t('visual.unreadable')}</p>
      <CodeBlock code={code} lang={lang} />
    </div>
  );
}

function inline(list: Token[] | undefined, key = ''): ReactNode[] {
  return (list ?? []).map((tok, i) => {
    const k = `${key}${i}`;
    switch (tok.type) {
      case 'strong':
        return <strong key={k}>{inline((tok as Tokens.Strong).tokens, k)}</strong>;
      case 'em':
        return <em key={k}>{inline((tok as Tokens.Em).tokens, k)}</em>;
      case 'del':
        return <del key={k}>{inline((tok as Tokens.Del).tokens, k)}</del>;
      case 'codespan':
        return (
          <code key={k} className="rounded bg-raised px-1 py-0.5 font-mono text-[0.85em]">
            {(tok as Tokens.Codespan).text}
          </code>
        );
      case 'br':
        return <br key={k} />;
      case 'link': {
        const l = tok as Tokens.Link;
        const href = safeHref(l.href);
        const content = inline(l.tokens, k);
        return href ? (
          <a
            key={k}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-accent underline underline-offset-2 break-words"
          >
            {content}
          </a>
        ) : (
          <Fragment key={k}>{content}</Fragment>
        );
      }
      case 'image': {
        // Never loaded: a reply must not make the browser contact another site.
        const im = tok as Tokens.Image;
        const href = safeHref(im.href);
        const label = `🖼 ${im.text || im.href}`;
        return href ? (
          <a
            key={k}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-accent underline"
          >
            {label}
          </a>
        ) : (
          <span key={k}>{label}</span>
        );
      }
      case 'text': {
        const tx = tok as Tokens.Text;
        return tx.tokens ? (
          <Fragment key={k}>{inline(tx.tokens, k)}</Fragment>
        ) : (
          <Fragment key={k}>{tx.text}</Fragment>
        );
      }
      case 'escape':
        return <Fragment key={k}>{(tok as Tokens.Escape).text}</Fragment>;
      default:
        // html and anything unknown: shown as the text it is.
        return <Fragment key={k}>{tok.raw}</Fragment>;
    }
  });
}

const HEADING: Record<number, string> = {
  1: 'text-lg font-semibold',
  2: 'text-base font-semibold',
  3: 'font-semibold',
};

function blocks(list: Token[], ctx: Ctx, key = ''): ReactNode[] {
  return list.map((tok, i) => {
    const k = `${key}${i}`;
    switch (tok.type) {
      case 'space':
      case 'def':
        return null;
      case 'heading': {
        const h = tok as Tokens.Heading;
        const Tag = `h${Math.min(h.depth + 2, 6)}` as 'h3';
        return (
          <Tag key={k} className={`mt-3 mb-1 first:mt-0 ${HEADING[h.depth] ?? 'font-medium'}`}>
            {inline(h.tokens, k)}
          </Tag>
        );
      }
      case 'paragraph':
        return (
          <p key={k} className="my-1.5 first:mt-0 last:mb-0 break-words">
            {inline((tok as Tokens.Paragraph).tokens, k)}
          </p>
        );
      case 'blockquote':
        return (
          <blockquote key={k} className="my-2 border-l-2 border-line pl-3 text-muted">
            {blocks((tok as Tokens.Blockquote).tokens, ctx, k)}
          </blockquote>
        );
      case 'hr':
        return <hr key={k} className="my-3 border-line" />;
      case 'code': {
        const c = tok as Tokens.Code;
        if (c.lang === 'change') {
          const spec = parseChangeBlock(c.text);
          const index = ctx.changeCount.n++;
          return spec && ctx.change ? <Fragment key={k}>{ctx.change(spec, index)}</Fragment> : null;
        }
        if (c.lang === 'screen') {
          const spec = parseScreenBlock(c.text);
          const index = ctx.screenCount.n++;
          return spec && ctx.screen ? <Fragment key={k}>{ctx.screen(spec, index)}</Fragment> : null;
        }
        if (c.lang === 'computer') {
          const actions = parseComputerBlock(c.text);
          const index = ctx.computerCount.n++;
          return actions && ctx.computer ? (
            <Fragment key={k}>{ctx.computer(actions, index)}</Fragment>
          ) : null;
        }
        if (c.lang === 'space') {
          // Where the reply takes the owner; nothing shows until the block is complete.
          const spec = parseSpace(c.text);
          return spec && ctx.space ? <Fragment key={k}>{ctx.space(spec)}</Fragment> : null;
        }
        const choices = c.lang === 'choices' ? parseChoices(c.text) : null;
        if (choices) return <ChoiceButtons key={k} choices={choices} onChoose={ctx.onChoose} />;
        if (c.lang && VISUAL_LANGS.has(c.lang)) {
          const chart = c.lang === 'chart' ? parseChart(c.text) : null;
          if (chart) return <Chart key={k} spec={chart} />;
          const diagram = c.lang === 'diagram' ? parseDiagram(c.text) : null;
          if (diagram) return <Diagram key={k} spec={diagram} />;
          const scene = c.lang === 'scene' ? parseScene(c.text) : null;
          if (scene) {
            return <Scene3D key={k} spec={scene} />;
          }
          if (ctx.streaming && tok === ctx.last) return <Drawing key={k} />;
          return <Unreadable key={k} code={c.text} lang={c.lang} />;
        }
        return <CodeBlock key={k} code={c.text} lang={c.lang} />;
      }
      case 'list': {
        const l = tok as Tokens.List;
        const items = l.items.map((item, j) => (
          <li key={j} className="break-words">
            {item.task && (
              <input
                type="checkbox"
                checked={!!item.checked}
                readOnly
                disabled
                className="mr-1.5 align-middle"
              />
            )}
            {item.loose
              ? blocks(
                  item.tokens.filter((x) => x.type !== 'checkbox'),
                  ctx,
                  `${k}-${j}`,
                )
              : item.tokens
                  .filter((x) => x.type !== 'checkbox')
                  .map((x, n) =>
                    x.type === 'text' ? (
                      <Fragment key={n}>
                        {inline((x as Tokens.Text).tokens ?? [x], `${k}-${j}-${n}`)}
                      </Fragment>
                    ) : (
                      <Fragment key={n}>{blocks([x], ctx, `${k}-${j}-${n}`)}</Fragment>
                    ),
                  )}
          </li>
        ));
        return l.ordered ? (
          <ol
            key={k}
            start={typeof l.start === 'number' ? l.start : undefined}
            className="my-1.5 list-decimal space-y-0.5 pl-5"
          >
            {items}
          </ol>
        ) : (
          <ul key={k} className="my-1.5 list-disc space-y-0.5 pl-5">
            {items}
          </ul>
        );
      }
      case 'table': {
        const tb = tok as Tokens.Table;
        const align = (a: Tokens.TableCell['align']) =>
          a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left';
        return (
          <div
            key={k}
            className="my-2 max-w-full overflow-x-auto rounded-lg border border-line"
            data-testid="md-table"
          >
            <table className="w-full border-collapse text-sm">
              <thead className="bg-raised">
                <tr>
                  {tb.header.map((c, j) => (
                    <th key={j} className={`px-3 py-1.5 font-medium ${align(c.align)}`}>
                      {inline(c.tokens, `${k}h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tb.rows.map((row, r) => (
                  <tr key={r} className="border-t border-line">
                    {row.map((c, j) => (
                      <td key={j} className={`px-3 py-1.5 align-top ${align(c.align)}`}>
                        {inline(c.tokens, `${k}r${r}c${j}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'html':
        return (
          <p key={k} className="my-1.5 whitespace-pre-wrap break-words">
            {tok.raw}
          </p>
        );
      case 'text': {
        const tx = tok as Tokens.Text;
        return (
          <p key={k} className="my-1.5 break-words">
            {inline(tx.tokens ?? [tx], k)}
          </p>
        );
      }
      default:
        return (
          <p key={k} className="my-1.5 whitespace-pre-wrap break-words">
            {tok.raw}
          </p>
        );
    }
  });
}

/**
 * Shows Markdown text. `onChoose` makes the buttons of a choices block send that option as the
 * owner's next message; without it they show but do nothing (an older reply, or while streaming).
 */
export function Markdown({
  text,
  onChoose,
  space,
  computer,
  screen,
  change,
  streaming = false,
  className = '',
}: {
  text: string;
  onChoose?: ((option: string) => void) | undefined;
  /** How a space block shows; without it, it shows nothing. */
  space?: ((spec: SpaceSpec) => ReactNode) | undefined;
  /** How a computer block shows (M51); without it, it shows nothing. */
  computer?: ((actions: ComputerAction[], index: number) => ReactNode) | undefined;
  /** How a screen block shows (M52); without it, it shows nothing. */
  screen?: ((spec: ScreenTask, index: number) => ReactNode) | undefined;
  /** How a change block shows (M53); without it, it shows nothing. */
  change?: ((spec: ChangeRequest, index: number) => ReactNode) | undefined;
  streaming?: boolean;
  className?: string;
}) {
  const list = useMemo(() => tokens(text), [text]);
  const last = [...list].reverse().find((x) => x.type !== 'space');
  return (
    <div className={`min-w-0 ${className}`} data-testid="markdown">
      {blocks(list, {
        onChoose,
        streaming,
        last,
        space,
        computer,
        computerCount: { n: 0 },
        screen,
        screenCount: { n: 0 },
        change,
        changeCount: { n: 0 },
      })}
    </div>
  );
}
