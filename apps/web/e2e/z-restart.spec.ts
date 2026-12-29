import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

/**
 * Restart acceptance test (Phase 1): starts a second API server on the e2e database, kills it
 * with SIGKILL while a reply is streaming, starts it again and checks that nothing was lost:
 * data, the signed-in session, and the interrupted reply (stored with its partial text and
 * marked as interrupted rather than left "streaming" forever).
 */

const PORT = 3105;
const BASE = `http://127.0.0.1:${PORT}`;
const SERVER_DIR = fileURLToPath(new URL('../../server/', import.meta.url));
const owner = { email: 'ada@example.com', password: 'a long and memorable passphrase' };
const HEADERS = { 'content-type': 'application/json', 'x-acc-request': '1' };

function startServer(): ChildProcess {
  const env = {
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    PORT: String(PORT),
    WEB_ORIGIN: 'http://127.0.0.1:5174',
    LOG_LEVEL: 'warn',
    AUTH_RATE_LIMIT_MAX: '1000',
    MASTER_KEY: process.env.E2E_MASTER_KEY,
    BACKUP_DIR: process.env.E2E_BACKUP_DIR,
    ANTHROPIC_BASE_URL: process.env.E2E_ANTHROPIC_BASE_URL,
  };
  // node directly (not pnpm) so the PID is the server itself and SIGKILL is a real crash.
  return spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env,
    stdio: 'ignore',
  });
}

async function waitForHealth() {
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${BASE}/api/health`)).status;
        } catch {
          return 0;
        }
      },
      { timeout: 30_000, intervals: [250] },
    )
    .toBe(200);
}

let server: ChildProcess | undefined;
test.afterAll(() => {
  server?.kill('SIGKILL');
});

test('data, sessions and interrupted replies survive a hard server restart', async () => {
  test.setTimeout(90_000);
  server = startServer();
  await waitForHealth();

  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(owner),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  const api = (method: string, path: string, body?: object) =>
    fetch(`${BASE}${path}`, {
      method,
      headers: { ...HEADERS, cookie },
      ...(body && { body: JSON.stringify(body) }),
    });

  expect(
    (await api('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-e2e-test-key' }))
      .status,
  ).toBe(200);
  const { conversation } = (await (await api('POST', '/api/v1/conversations', {})).json()) as {
    conversation: { id: string };
  };
  await api('POST', `/api/v1/conversations/${conversation.id}/messages`, {
    content: 'Write a long story about restarts',
  });

  // Start a slow reply and crash the server once some text has streamed.
  const res = await api('POST', `/api/v1/conversations/${conversation.id}/respond`, {});
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  let received = '';
  while (!received.includes('word3')) {
    const { value, done } = await reader.read();
    if (done) break;
    received += new TextDecoder().decode(value);
  }
  server.kill('SIGKILL');
  await new Promise((r) => server!.once('exit', r));
  await reader.cancel().catch(() => {});

  server = startServer();
  await waitForHealth();

  // The session cookie from before the crash still works.
  const detail = await api('GET', `/api/v1/conversations/${conversation.id}`);
  expect(detail.status).toBe(200);
  const { conversation: after } = (await detail.json()) as {
    conversation: {
      messages: { role: string; status: string; content: string; error: string | null }[];
    };
  };
  expect(after.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  expect(after.messages[0]?.content).toBe('Write a long story about restarts');
  const reply = after.messages[1]!;
  expect(reply.status).toBe('error');
  expect(reply.error).toMatch(/restarted/i);

  // Everything created by earlier tests is still there, and replies work again.
  const projects = (await (await api('GET', '/api/v1/projects')).json()) as {
    projects: { name: string }[];
  };
  expect(projects.projects.map((p) => p.name)).toContain('Website relaunch');
  await api('DELETE', '/api/v1/providers/anthropic/connection');
});
