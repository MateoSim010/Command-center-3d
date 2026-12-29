import { createHash } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { SearchProvider, SearchResult, SourceKind, SourceSignals } from '@acc/contracts';
import { AppError } from '../../http/errors.js';

/** Bytes read from a page at most; the rest is not downloaded. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** Characters of readable text kept per source. */
export const MAX_SOURCE_TEXT = 200_000;
export const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
/** A generic name: no owner, project or machine details leave with a request. */
const USER_AGENT = 'AICommandCenter-Research/1.0 (+web research for its owner)';

const TEXT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
];

// ── Which addresses may be read ────────────────────────────────────────────────────────────

/**
 * Addresses that are not the public internet: this computer, the home network, Tailscale
 * (100.64/10), link-local and the cloud metadata address, multicast and reserved ranges. A page
 * is only read when every address of its host is public, checked again for each redirect and at
 * the moment of connecting (so a host cannot switch to a private address in between).
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as IPv4.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
    if (mapped) return isPublicAddress(mapped);
    return !blocked.check(address, 'ipv6');
  }
  return false;
}

export interface WebAccessOptions {
  /**
   * host:port pairs that may be read although they are not public. Empty in normal use; the
   * end-to-end tests set it (RESEARCH_ALLOW_HOSTS) for their local stand-in web server.
   */
  allowHosts?: readonly string[];
  /** For tests: resolve names without DNS. */
  lookup?: LookupFunction;
}

/** A DNS lookup that refuses private addresses, used for the actual connection. */
function guardedLookup(base: LookupFunction, allowed: boolean): LookupFunction {
  return (hostname, options, callback) => {
    base(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) return callback(new Error('no address'), '', 0);
      if (!allowed && list.some((a) => !isPublicAddress(a.address))) {
        const error = new Error('private address') as NodeJS.ErrnoException;
        error.code = 'EPRIVATE';
        return callback(error, '', 0);
      }
      if (options.all) return callback(null, list);
      const first = list[0] as LookupAddress;
      return callback(null, first.address, first.family);
    });
  };
}

export class WebError extends AppError {
  constructor(message: string) {
    super(400, 'web_error', message);
  }
}

/** Checks an address before any request is made. */
export function checkUrl(raw: string, allowHosts: readonly string[] = []): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebError('That is not a valid web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebError('Only http and https pages can be read.');
  }
  if (url.username || url.password) {
    throw new WebError('Web addresses with a user name or password are not read.');
  }
  const allowed = allowHosts.includes(url.host);
  if (!allowed) {
    if (url.port && url.port !== '80' && url.port !== '443') {
      throw new WebError('Only the standard web ports (80 and 443) can be read.');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicAddress(host)) {
      throw new WebError('This address is not on the public internet, so it is not read.');
    }
    if (
      /^(localhost|.*\.local|.*\.internal|.*\.localhost|.*\.home\.arpa|.*\.ts\.net)$/i.test(host)
    ) {
      throw new WebError('This address is not on the public internet, so it is not read.');
    }
  }
  url.hash = '';
  return url;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  contentType: string;
  status: number;
  body: string;
}

function requestOnce(
  url: URL,
  options: WebAccessOptions,
  signal: AbortSignal,
): Promise<{ status: number; location?: string; contentType: string; body?: string }> {
  const allowed = (options.allowHosts ?? []).includes(url.host);
  const lookup = guardedLookup(options.lookup ?? dnsLookup, allowed);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      {
        lookup,
        signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '')
          .split(';')[0]!
          .trim()
          .toLowerCase();
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ status, location: res.headers.location, contentType });
        }
        if (status >= 400) {
          res.resume();
          return resolve({ status, contentType });
        }
        if (contentType && !TEXT_TYPES.includes(contentType)) {
          res.destroy();
          return resolve({ status, contentType });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_PAGE_BYTES) {
            chunks.push(chunk.subarray(0, chunk.length - (size - MAX_PAGE_BYTES)));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const done = () =>
          resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8') });
        res.on('end', done);
        res.on('close', done);
        res.on('error', reject);
      },
    );
    req.on('error', reject);
  });
}

/** Reads one public page (following up to five redirects, each checked again). */
export async function fetchPage(
  raw: string,
  options: WebAccessOptions = {},
  outer?: AbortSignal,
): Promise<FetchedPage> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(outer ? [outer] : []),
  ]);
  let url = checkUrl(raw, options.allowHosts);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res;
    try {
      res = await requestOnce(url, options, signal);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPRIVATE') {
        throw new WebError('This address is not on the public internet, so it is not read.');
      }
      if (signal.aborted) throw new WebError('The page took too long to answer.');
      throw new WebError(
        code === 'ENOTFOUND'
          ? 'This web address does not exist.'
          : 'The page could not be reached.',
      );
    }
    if (res.location) {
      url = checkUrl(new URL(res.location, url).toString(), options.allowHosts);
      continue;
    }
    if (res.status >= 400) throw new WebError(`The page answered with HTTP ${res.status}.`);
    if (res.body === undefined) {
      throw new WebError(
        res.contentType === 'application/pdf'
          ? 'This is a PDF; only web pages and text can be read for now.'
          : `This is not a web page or text (${res.contentType || 'unknown type'}).`,
      );
    }
    return {
      url: raw,
      finalUrl: url.toString(),
      contentType: res.contentType || 'text/html',
      status: res.status,
      body: res.body,
    };
  }
  throw new WebError('The page redirects too often.');
}

// ── From HTML to readable text ─────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
  eacute: 'é',
  euml: 'ë',
  iuml: 'ï',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

export interface PageText {
  title: string;
  text: string;
  published: string | null;
  links: string[];
}

const meta = (html: string, names: string[]) => {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:name|property|itemprop)=["']${name}["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property|itemprop)=["']${name}["']`,
      'i',
    );
    const m = re.exec(html);
    const value = m?.[1] ?? m?.[2];
    if (value) return decodeEntities(value).trim();
  }
  return null;
};

/** An ISO date (yyyy-mm-dd) from a date-like string, or null. */
function isoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getUTCFullYear();
  if (year < 1990 || year > new Date().getUTCFullYear() + 1) return null;
  return d.toISOString().slice(0, 10);
}

/** The readable text of a page: no scripts, styles, menus or markup; paragraphs kept. */
export function pageText(body: string, contentType: string, base: string): PageText {
  if (!/html|xml/.test(contentType) || contentType === 'application/json') {
    const text = body.replace(/\r\n?/g, '\n').trim();
    return { title: '', text, published: null, links: [] };
  }
  const html = body;
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const published = isoDate(
    meta(html, [
      'article:published_time',
      'datePublished',
      'date',
      'DC.date.issued',
      'citation_publication_date',
    ]) ?? /<time[^>]+datetime=["']([^"']+)["']/i.exec(html)?.[1],
  );
  const links: string[] = [];
  for (const m of html.matchAll(/<a\s[^>]*href=["']([^"'#][^"']*)["']/gi)) {
    try {
      const u = new URL(decodeEntities(m[1]!), base);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !links.includes(u.toString())) {
        links.push(u.toString());
      }
    } catch {
      // not an address
    }
    if (links.length >= 40) break;
  }
  const text = decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(
        /<(script|style|noscript|svg|template|head|nav|footer|form|iframe)\b[\s\S]*?<\/\1\s*>/gi,
        ' ',
      )
      .replace(/<(br|hr)\b[^>]*>/gi, '\n')
      .replace(
        /<\/?(p|div|section|article|main|header|li|ul|ol|tr|table|h[1-6]|blockquote|pre|dd|dt|figcaption)\b[^>]*>/gi,
        '\n',
      )
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text, published, links };
}

// ── What the address says about a source ───────────────────────────────────────────────────

const SCHOLARLY = [
  'doi.org',
  'arxiv.org',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'nature.com',
  'science.org',
  'sciencedirect.com',
  'springer.com',
  'link.springer.com',
  'wiley.com',
  'onlinelibrary.wiley.com',
  'thelancet.com',
  'nejm.org',
  'bmj.com',
  'plos.org',
  'jstor.org',
  'ieee.org',
  'acm.org',
  'semanticscholar.org',
  'scholar.google.com',
  'cochranelibrary.com',
];
const REFERENCE = ['wikipedia.org', 'britannica.com', 'wikidata.org'];

const endsWith = (host: string, domains: string[]) =>
  domains.some((d) => host === d || host.endsWith(`.${d}`));

export function sourceKind(hostname: string): SourceKind {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (
    /(^|\.)gov(\.[a-z]{2})?$/.test(host) ||
    /(^|\.)(overheid|rijksoverheid|europa)\.(nl|eu)$/.test(host) ||
    host.endsWith('.gouv.fr') ||
    host.endsWith('.gc.ca') ||
    host.endsWith('.admin.ch') ||
    host === 'europa.eu' ||
    host.endsWith('.europa.eu')
  ) {
    return 'government';
  }
  if (
    /(^|\.)(edu|ac\.[a-z]{2}|edu\.[a-z]{2})$/.test(host) ||
    /(^|\.)(uva|uu|tudelft|rug|leidenuniv|ru|vu|eur|tue|utwente|wur|maastrichtuniversity)\.nl$/.test(
      host,
    )
  ) {
    return 'education';
  }
  if (endsWith(host, SCHOLARLY)) return 'scholarly';
  if (endsWith(host, REFERENCE)) return 'reference';
  return 'other';
}

export function signalsOf(finalUrl: string, page: PageText): SourceSignals {
  const url = new URL(finalUrl);
  return {
    https: url.protocol === 'https:',
    kind: sourceKind(url.hostname),
    published: page.published,
    words: page.text ? page.text.split(/\s+/).length : 0,
  };
}

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// ── Search providers ───────────────────────────────────────────────────────────────────────

export interface SearchConfig {
  provider: SearchProvider;
  baseUrl: string | null;
  apiKey: string | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** One search at the owner's provider. Only the query leaves; results come back as data. */
export async function webSearch(
  config: SearchConfig,
  query: string,
  limit: number,
  fetchImpl: typeof fetch = fetch,
  outer?: AbortSignal,
): Promise<SearchResult[]> {
  const signal = AbortSignal.any([
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(outer ? [outer] : []),
  ]);
  let res: Response;
  try {
    if (config.provider === 'searxng') {
      const url = new URL(`${config.baseUrl ?? ''}/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('format', 'json');
      res = await fetchImpl(url, {
        signal,
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      });
    } else if (config.provider === 'brave') {
      const url = new URL('https://api.search.brave.com/res/v1/web/search');
      url.searchParams.set('q', query);
      url.searchParams.set('count', String(limit));
      res = await fetchImpl(url, {
        signal,
        headers: { accept: 'application/json', 'x-subscription-token': config.apiKey ?? '' },
      });
    } else {
      res = await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.apiKey ?? ''}`,
        },
        body: JSON.stringify({ query, max_results: limit }),
      });
    }
  } catch {
    throw new WebError(
      signal.aborted
        ? 'The search service took too long to answer.'
        : 'The search service could not be reached.',
    );
  }
  if (config.provider !== 'searxng' && (res.status === 401 || res.status === 403)) {
    throw new WebError('The search service refused the key. Check it on the Research page.');
  }
  if (res.status === 429) throw new WebError('The search service limit is reached for now.');
  if (!res.ok) {
    throw new WebError(
      config.provider === 'searxng' && res.status === 403
        ? 'SearXNG refused JSON: turn on the "json" format in its settings.'
        : `The search service answered with HTTP ${res.status}.`,
    );
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new WebError(
      config.provider === 'searxng'
        ? 'SearXNG did not answer with JSON: turn on the "json" format in its settings.'
        : 'The search service gave an answer that could not be read.',
    );
  }
  const rows: Record<string, unknown>[] =
    config.provider === 'brave'
      ? (((data as { web?: { results?: unknown[] } }).web?.results ?? []) as Record<
          string,
          unknown
        >[])
      : (((data as { results?: unknown[] }).results ?? []) as Record<string, unknown>[]);
  return rows
    .filter((r) => /^https?:\/\//.test(str(r.url)))
    .slice(0, limit)
    .map((r) => ({
      url: str(r.url),
      title: decodeEntities(str(r.title).replace(/<[^>]+>/g, '')).slice(0, 300),
      snippet: decodeEntities(str(r.content || r.description).replace(/<[^>]+>/g, '')).slice(
        0,
        600,
      ),
      published: isoDate(str(r.publishedDate || r.published_date || r.page_age) || null),
    }));
}
