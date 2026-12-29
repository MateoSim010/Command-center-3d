#!/usr/bin/env node
/**
 * Runs the Command Center on this computer as a local dashboard (one address, local AI).
 *
 *   pnpm local:setup   check requirements, create .env with a fresh master key, start the
 *                      database, apply migrations, build the app
 *   pnpm local:start   start the database and the app at http://localhost:3000
 *   pnpm local:open    the same in the background (Docker and the local agent too), then open
 *                      the app in its own window
 *   pnpm local:stop    stop what local:open started, and the database
 *   pnpm local:shortcut   (Windows) put icons for local:open and local:stop on the desktop
 *
 * Plain Node (no dependencies) so it runs before anything is built, on Windows, macOS and Linux.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const PORT = Number(process.env.ACC_PORT ?? 3000);
const URL_LOCAL = `http://localhost:${PORT}`;
const OLLAMA = 'http://127.0.0.1:11434';
const isWindows = process.platform === 'win32';
/** Logs of the background app, next to the backups. */
const DATA_DIR = path.join(os.homedir(), '.acc');
const LOG_DIR = path.join(DATA_DIR, 'logs');
/** Where the background app listens for "stop". A pipe, so no process id can go stale. */
const CONTROL = isWindows
  ? `\\\\.\\pipe\\acc-local-${PORT}`
  : path.join(DATA_DIR, `local-${PORT}.sock`);
/** The desktop icons pass this: keep the window open after an error, so it can be read. */
const PAUSE = process.argv.includes('--pause');

const say = (msg = '') => console.log(msg);
const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  if (PAUSE && isWindows) spawnSync('cmd', ['/c', 'pause'], { stdio: 'inherit' });
  process.exit(1);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(1000);
  }
  return false;
}

/**
 * pnpm and docker are .cmd/.exe shims on Windows, which only a shell finds. There the command
 * line is passed as one string (all arguments here are fixed, without spaces or quotes).
 */
function spawnFixed(cmd, args, opts) {
  return isWindows
    ? spawn([cmd, ...args].join(' '), { ...opts, shell: true })
    : spawn(cmd, args, opts);
}

/** Runs a command, streaming its output. Resolves with the exit code. */
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawnFixed(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
    child.on('error', () => resolve(127));
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function quiet(cmd, args) {
  return new Promise((resolve) => {
    const child = spawnFixed(cmd, args, { cwd: ROOT, stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

async function checkRequirements({ startDocker = false } = {}) {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 24)
    fail(`Node 24 or newer is needed (this is ${process.version}). https://nodejs.org`);
  if (!(await quiet('docker', ['compose', 'version']))) {
    fail(
      'Docker is needed for the database. Install Docker Desktop (https://docker.com) and start it.',
    );
  }
  if (await quiet('docker', ['info'])) return;
  if (!startDocker) fail('Docker is installed but not running. Start it first.');
  say('• Starting Docker. This can take a minute…');
  await launchDocker();
  if (!(await waitFor(() => quiet('docker', ['info']), 180_000)))
    fail('Docker did not start within 3 minutes. Open Docker Desktop and see what it says.');
}

/** Docker Desktop's own command (4.37 and newer), else its program file. */
async function launchDocker() {
  if (await quiet('docker', ['desktop', 'start'])) return;
  if (!isWindows) return;
  const exe = [
    [process.env.ProgramFiles, 'Docker/Docker/Docker Desktop.exe'],
    [process.env.LOCALAPPDATA, 'Programs/DockerDesktop/Docker Desktop.exe'],
  ]
    .filter(([base]) => base)
    .map(([base, file]) => path.join(base, file))
    .find((file) => existsSync(file));
  if (!exe) fail('Docker Desktop was not found. Start it yourself, then try again.');
  startDetached(exe, []);
}

function startDetached(file, args, opts = {}) {
  const child = spawn(file, args, { stdio: 'ignore', detached: true, ...opts });
  child.on('error', () => {});
  child.unref();
}

function ensureEnv() {
  if (!existsSync(ENV_FILE)) {
    copyFileSync(path.join(ROOT, '.env.example'), ENV_FILE);
    say('• Created .env from .env.example');
  }
  const env = readFileSync(ENV_FILE, 'utf8');
  if (/^MASTER_KEY=\s*$/m.test(env)) {
    const key = randomBytes(32).toString('base64');
    writeFileSync(ENV_FILE, env.replace(/^MASTER_KEY=\s*$/m, `MASTER_KEY=${key}`));
    say('• Generated a master key in .env. Back up .env: without it, saved API keys are lost.');
  }
}

async function database() {
  say('• Starting the database (Docker)…');
  if ((await run('pnpm', ['db:up'])) !== 0) fail('The database did not start.');
  if ((await run('pnpm', ['db:migrate'])) !== 0) fail('Could not update the database.');
}

async function ollamaStatus() {
  try {
    const res = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const { models = [] } = await res.json();
    say(
      models.length
        ? `• Ollama is running with ${models.length} model(s). Connect it in Settings → AI providers.`
        : '• Ollama is running but has no models yet. Download one in Settings → AI providers.',
    );
  } catch {
    say('• Ollama is not running. For local AI, install it from https://ollama.com and start it.');
  }
}

/** The app in a window of its own (Edge comes with Windows), else a normal browser tab. */
function openWindow(url) {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean)
    .map((base) => path.join(base, 'Microsoft/Edge/Application/msedge.exe'))
    .find((file) => existsSync(file));
  if (isWindows && edge) startDetached(edge, [`--app=${url}`]);
  else openBrowser(url);
}

function openBrowser(url) {
  const [cmd, args] = isWindows
    ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  startDetached(cmd, args);
}

async function setup() {
  await checkRequirements();
  ensureEnv();
  await database();
  say('• Building the app…');
  if ((await run('pnpm', ['--filter', '@acc/web', 'build'])) !== 0) fail('The build failed.');
  await ollamaStatus();
  say(`\n✓ Ready. Start it any time with:  pnpm local:start   (then open ${URL_LOCAL})`);
}

function checkInstalled() {
  if (!existsSync(ENV_FILE)) fail('Run  pnpm local:setup  first.');
  if (!existsSync(path.join(ROOT, 'apps/web/dist/index.html'))) {
    fail('The app is not built yet. Run  pnpm local:setup  first.');
  }
}

const serverEnv = () => ({
  ...process.env,
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  PORT: String(PORT),
  WEB_ORIGIN: URL_LOCAL,
  WEB_DIST: path.join(ROOT, 'apps/web/dist'),
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
});

async function start() {
  checkInstalled();
  await checkRequirements();
  await database();
  await ollamaStatus();
  say(`\n✓ AI Command Center: ${URL_LOCAL}   (Ctrl+C to stop)\n`);
  if (!process.argv.includes('--no-open')) setTimeout(() => openBrowser(URL_LOCAL), 2500);
  const code = await run('pnpm', ['--filter', '@acc/server', 'start'], {
    env: serverEnv(),
  });
  process.exit(code);
}

/** Whether the Command Center (and not some other program) answers on the port. */
async function healthy() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok && (await res.json()).components?.database?.status === 'ok';
  } catch {
    return false;
  }
}

/**
 * Talks to the background app. Resolves with false when there is none; otherwise with true, for
 * "stop" once it has stopped. One line each way: a Windows pipe cannot be closed halfway, so
 * neither side can wait for the other to finish sending.
 */
function control(message) {
  return new Promise((resolve) => {
    const socket = net.connect(CONTROL);
    let connected = false;
    const done = () => {
      resolve(connected);
      socket.destroy();
    };
    socket.on('connect', () => {
      connected = true;
      socket.write(`${message}\n`);
    });
    socket.on('data', done);
    socket.on('error', done);
    socket.on('close', done);
  });
}

async function open() {
  if (await healthy()) return openWindow(URL_LOCAL);
  checkInstalled();
  if (!(await control('ping'))) {
    await checkRequirements({ startDocker: true });
    await database();
    say('• Starting the Command Center…');
    startDetached(process.execPath, [fileURLToPath(import.meta.url), 'background'], { cwd: ROOT });
    if (!(await waitFor(() => control('ping'), 15_000))) fail('The background app did not start.');
  }
  // Stop waiting as soon as the background app gives up, for example because the port is taken.
  let gone = false;
  await waitFor(async () => (await healthy()) || (gone = !(await control('ping'))), 60_000);
  if (gone || !(await healthy())) {
    const log = path.join(LOG_DIR, 'server.log');
    const tail = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').slice(-15) : [];
    fail(`The Command Center did not start. From ${log}:\n\n${tail.join('\n')}`);
  }
  openWindow(URL_LOCAL);
  say(`\n✓ AI Command Center: ${URL_LOCAL}`);
}

/** Opens a log for writing and keeps the one of the previous start. */
function openLog(name) {
  mkdirSync(LOG_DIR, { recursive: true });
  const file = path.join(LOG_DIR, `${name}.log`);
  if (existsSync(file)) renameSync(file, path.join(LOG_DIR, `${name}.previous.log`));
  return openSync(file, 'w', 0o600);
}

/** The local agent only has something to do after pairing (Settings → Devices). */
function agentPaired() {
  const file = process.env.ACC_AGENT_CONFIG ?? path.join(os.homedir(), '.acc-agent/config.json');
  try {
    return Boolean(JSON.parse(readFileSync(file, 'utf8')).token);
  } catch {
    return false;
  }
}

/**
 * Runs the server and the local agent without a window until `stop` asks it to end. It has no
 * console itself; `windowsHide` gives each child a hidden one, which whatever they start shares.
 */
async function background() {
  mkdirSync(DATA_DIR, { recursive: true });
  let stopping;
  const children = [];
  const child = (name, args, opts) => {
    const log = openLog(name);
    const proc = spawn(process.execPath, args, {
      windowsHide: true,
      ...opts,
      stdio: ['ignore', log, log, ...(opts.ipc ? ['ipc'] : [])],
    });
    const exited = new Promise((resolve) => {
      proc.on('error', resolve);
      proc.on('exit', resolve);
    });
    children.push({ proc, exited });
    return { proc, exited };
  };

  const stopAll = () =>
    (stopping ??= (async () => {
      for (const { proc } of children) {
        // Windows has no signals: kill() there ends a program at once. So ask the server first.
        if (proc.connected) proc.send('shutdown', () => {});
        else proc.kill();
      }
      const all = Promise.all(children.map((c) => c.exited));
      await Promise.race([all, sleep(10_000)]);
      for (const { proc } of children) proc.kill('SIGKILL');
      await all;
    })());

  const requests = net.createServer((socket) => {
    let message = '';
    socket.on('error', () => {});
    socket.on('data', async (chunk) => {
      message += chunk;
      if (!message.endsWith('\n')) return;
      if (message !== 'stop\n') return void socket.write('ok\n');
      await stopAll();
      socket.write('ok\n', () => process.exit(0));
    });
  });
  // Only one at a time: a second one cannot listen and ends here. Outside Windows a socket file
  // can be left over from a crash; `open` only starts this when nothing answers on it.
  if (!isWindows) rmSync(CONTROL, { force: true });
  await new Promise((resolve) => {
    requests.on('error', () => process.exit(1));
    requests.listen(CONTROL, resolve);
  });
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => void stopAll().then(() => process.exit(0)));

  const server = child(
    'server',
    ['--env-file-if-exists=../../.env', '--import', 'tsx', 'src/index.ts'],
    { cwd: path.join(ROOT, 'apps/server'), env: serverEnv(), ipc: true },
  );
  if (agentPaired())
    child('agent', ['--import', 'tsx', 'src/cli.ts', 'start'], {
      cwd: path.join(ROOT, 'apps/agent'),
    });
  await server.exited;
  if (stopping) return; // The stop request ends this process, after its answer.
  await stopAll();
  process.exit(1);
}

async function stop() {
  const stopped = await control('stop');
  if (!stopped && (await healthy()))
    fail('It was started with  pnpm local:start.  Press Ctrl+C in that window to stop it.');
  // Docker itself stays on: other programs may use it.
  if (await quiet('docker', ['info'])) await run('pnpm', ['db:stop']);
  say('\n✓ The Command Center is stopped. Docker Desktop is still running.');
}

/** An .ico file around the app's PNG icon (Windows shortcuts cannot use a PNG). */
function writeIcon(file) {
  const png = readFileSync(path.join(ROOT, 'apps/web/public/icon-192.png'));
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(192, 6);
  header.writeUInt8(192, 7);
  header.writeUInt16LE(1, 10); // colour planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  writeFileSync(file, Buffer.concat([header, png]));
}

function shortcut() {
  if (!isWindows) fail('Desktop icons are for Windows. Use  pnpm local:open  here.');
  mkdirSync(DATA_DIR, { recursive: true });
  const icon = path.join(DATA_DIR, 'command-center.ico');
  writeIcon(icon);
  // Values go in as environment variables, so no path needs quoting inside the script.
  const script = `
    $ErrorActionPreference = 'Stop'
    $shell = New-Object -ComObject WScript.Shell
    $desktop = [Environment]::GetFolderPath('Desktop')
    foreach ($item in @(@('Command Center', 'open'), @('Stop Command Center', 'stop'))) {
      $link = $shell.CreateShortcut((Join-Path $desktop ($item[0] + '.lnk')))
      $link.TargetPath = $env:ACC_NODE
      $link.Arguments = '"' + $env:ACC_SCRIPT + '" ' + $item[1] + ' --pause'
      $link.WorkingDirectory = $env:ACC_ROOT
      if ($item[1] -eq 'open') { $link.IconLocation = $env:ACC_ICON + ',0' }
      else { $link.IconLocation = $env:SystemRoot + '\\System32\\shell32.dll,27' }
      $link.Save()
    }`;
  const { status } = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        ACC_NODE: process.execPath,
        ACC_SCRIPT: fileURLToPath(import.meta.url),
        ACC_ROOT: ROOT,
        ACC_ICON: icon,
      },
    },
  );
  if (status !== 0) fail('Could not create the icons.');
  say('✓ Your desktop now has "Command Center" and "Stop Command Center".');
}

const commands = { setup, start, open, stop, shortcut, background };
const command = commands[process.argv[2]];
if (command) await command();
else fail('Usage: node scripts/local.mjs setup|start [--no-open]|open|stop|shortcut');
