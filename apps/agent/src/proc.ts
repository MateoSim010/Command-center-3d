import { type ChildProcess, execFile, spawn } from 'node:child_process';

/**
 * Environment variables a child process keeps. Everything else, including tokens and keys the
 * agent's own environment may hold (GITHUB_TOKEN, ANTHROPIC_API_KEY, AWS_*, …), is left out.
 */
const KEPT_ENV = [
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'USER',
  'USERNAME',
  'LOGNAME',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
];

/** Kept for Git only, so pull and push can use the user's SSH agent. */
const GIT_EXTRA_ENV = ['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'DISPLAY'];

export function scrubbedEnv(extra: readonly string[] = []): NodeJS.ProcessEnv {
  const wanted = new Set([...KEPT_ENV, ...extra]);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Windows environment names are case-insensitive (Path, SystemRoot, …).
    if (value !== undefined && wanted.has(key.toUpperCase())) env[key] = value;
  }
  return env;
}

export const gitEnv = (): NodeJS.ProcessEnv => ({
  ...scrubbedEnv(GIT_EXTRA_ENV),
  // Never wait for a password on a terminal nobody sees; fail instead.
  GIT_TERMINAL_PROMPT: '0',
  // Paths are paths, never patterns ("*" or ":(glob)" in a file name means nothing special).
  GIT_LITERAL_PATHSPECS: '1',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
});

export const taskEnv = (): NodeJS.ProcessEnv => ({
  ...scrubbedEnv(),
  CI: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
});

/** Stops a process and everything it started. */
export function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    // Started detached, so the child leads its own process group.
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-(child.pid ?? 0), 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }, 3000).unref();
}

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs: number;
  /** Stdout beyond this is dropped (and `truncated` set). */
  maxBytes: number;
}

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}

const MAX_STDERR = 64 * 1024;

/** Runs a program without a shell and collects its output within limits. */
export function run(command: string, args: readonly string[], opts: RunOptions) {
  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    let truncated = false;
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, opts.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (outBytes >= opts.maxBytes) {
        truncated = true;
        return;
      }
      const room = opts.maxBytes - outBytes;
      if (chunk.length > room) truncated = true;
      const kept = chunk.subarray(0, room);
      out.push(kept);
      outBytes += kept.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr, truncated, timedOut });
    });
    if (opts.input !== undefined) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(opts.input);
    }
  });
}
