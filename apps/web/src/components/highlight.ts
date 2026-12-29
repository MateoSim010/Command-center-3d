/**
 * A small code colouring for replies (M42): comments, strings, numbers and keywords, per family
 * of languages. A pattern scan, not a parser: good enough to read code, and nothing runs.
 */

export interface CodePart {
  text: string;
  kind: 'comment' | 'string' | 'number' | 'keyword' | null;
}

const C_LIKE = [
  'abstract',
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'go',
  'if',
  'impl',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'match',
  'mut',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'pub',
  'public',
  'return',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'use',
  'var',
  'void',
  'while',
  'yield',
];
const PYTHON = [
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'False',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'None',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'True',
  'try',
  'while',
  'with',
  'yield',
];
const SHELL = [
  'case',
  'do',
  'done',
  'echo',
  'elif',
  'else',
  'esac',
  'export',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'return',
  'then',
  'while',
];
const SQL = [
  'and',
  'as',
  'by',
  'create',
  'delete',
  'from',
  'group',
  'having',
  'in',
  'insert',
  'into',
  'is',
  'join',
  'left',
  'limit',
  'not',
  'null',
  'on',
  'or',
  'order',
  'right',
  'select',
  'set',
  'table',
  'update',
  'values',
  'where',
  'with',
];

interface Family {
  keywords: Set<string>;
  lineComment: string[];
  blockComment: boolean;
  caseInsensitive?: boolean;
}

const families: Record<string, Family> = {
  c: { keywords: new Set(C_LIKE), lineComment: ['//'], blockComment: true },
  python: { keywords: new Set(PYTHON), lineComment: ['#'], blockComment: false },
  shell: { keywords: new Set(SHELL), lineComment: ['#'], blockComment: false },
  sql: {
    keywords: new Set(SQL),
    lineComment: ['--'],
    blockComment: true,
    caseInsensitive: true,
  },
  data: {
    keywords: new Set(['true', 'false', 'null', 'yes', 'no']),
    lineComment: ['#'],
    blockComment: false,
  },
};

const ALIASES: Record<string, keyof typeof families> = {
  js: 'c',
  javascript: 'c',
  jsx: 'c',
  ts: 'c',
  typescript: 'c',
  tsx: 'c',
  mjs: 'c',
  java: 'c',
  c: 'c',
  cpp: 'c',
  'c++': 'c',
  cs: 'c',
  csharp: 'c',
  go: 'c',
  rust: 'c',
  rs: 'c',
  kotlin: 'c',
  swift: 'c',
  php: 'c',
  dart: 'c',
  css: 'c',
  scss: 'c',
  py: 'python',
  python: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  shell: 'shell',
  powershell: 'shell',
  ps1: 'shell',
  cmd: 'shell',
  console: 'shell',
  sql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  json: 'data',
  yaml: 'data',
  yml: 'data',
  toml: 'data',
  ini: 'data',
};

export function highlight(code: string, language: string): CodePart[] {
  const name = ALIASES[language];
  if (!name || code.length > 50_000) return [{ text: code, kind: null }];
  const f = families[name]!;
  const out: CodePart[] = [];
  const push = (text: string, kind: CodePart['kind']) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  let i = 0;
  while (i < code.length) {
    const rest = code.slice(i);
    const line = f.lineComment.find((m) => rest.startsWith(m));
    if (line) {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? code.length : end;
      push(code.slice(i, stop), 'comment');
      i = stop;
      continue;
    }
    if (f.blockComment && rest.startsWith('/*')) {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      push(code.slice(i, stop), 'comment');
      i = stop;
      continue;
    }
    const ch = code[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < code.length && code[j] !== ch && !(ch !== '`' && code[j] === '\n')) {
        j += code[j] === '\\' ? 2 : 1;
      }
      push(code.slice(i, Math.min(j + 1, code.length)), 'string');
      i = Math.min(j + 1, code.length);
      continue;
    }
    const num = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/.exec(rest);
    if (num && !/[\w$]/.test(code[i - 1] ?? '')) {
      push(num[0], 'number');
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      const w = word[0];
      push(w, f.keywords.has(f.caseInsensitive ? w.toLowerCase() : w) ? 'keyword' : null);
      i += w.length;
      continue;
    }
    push(ch, null);
    i++;
  }
  return out;
}
