import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AGENT_VERSION, type AgentStatus, type RunningAgent, startAgent } from '@acc/agent';
import { randomBytes } from 'node:crypto';
import { AGENT_CLOSE, AGENT_PROTOCOL_VERSION, type Device } from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Response bodies used below; which fields exist depends on the endpoint. */
interface Body {
  token: string;
  error: { code: string };
  devices: Device[];
  entries: { name: string }[];
}

const database = createTestDatabase();
let app: FastifyInstance;
let serverUrl: string;
let auth: Record<string, string>;
let base: string;
let vault: string;
const agents: RunningAgent[] = [];

describe.skipIf(!TEST_DATABASE_URL)('local agent devices', () => {
  beforeAll(async () => {
    await database.setup();
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-devices-'));
    vault = path.join(base, 'Vault');
    await mkdir(path.join(vault, 'Projects'), { recursive: true });
    await writeFile(path.join(vault, 'Projects', 'Plan.md'), '# Plan\n\nLink [[Roadmap]].\n');
    await writeFile(path.join(vault, '.env'), 'SECRET=1');
    await writeFile(path.join(base, 'outside.txt'), 'not allowed');
  });
  afterAll(async () => {
    await database.close();
    await rm(base, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    serverUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    auth = await signedIn(app);
  });
  afterEach(async () => {
    for (const a of agents.splice(0)) a.stop();
    await app.close();
  });

  async function pair(name = 'Studio PC') {
    const code = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pairing-codes',
      headers: auth,
    });
    expect(code.statusCode).toBe(201);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: { code: code.json<{ code: string }>().code, name, platform: 'win32' },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ device: { id: string }; token: string }>();
  }

  /** Starts a real agent and resolves once the server has welcomed it. */
  async function connect(token: string) {
    const statuses: AgentStatus[] = [];
    let online: () => void = () => {};
    const ready = new Promise<void>((r) => (online = r));
    const agent = startAgent({
      config: { serverUrl, token, roots: [{ name: 'vault', path: vault }], exclude: [] },
      backoff: [50],
      onStatus: (s) => {
        statuses.push(s);
        if (s === 'online') online();
      },
    });
    agents.push(agent);
    await ready;
    return { agent, statuses };
  }

  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });

  it('pairs with a one-time code that expires', async () => {
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/devices/pairing-codes', headers: csrf }))
        .statusCode,
    ).toBe(401);

    const code = (
      await app.inject({ method: 'POST', url: '/api/v1/devices/pairing-codes', headers: auth })
    ).json<{ code: string; expiresAt: string }>();
    expect(code.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(new Date(code.expiresAt).getTime()).toBeGreaterThan(Date.now() + 9 * 60 * 1000);

    // Typed without the dash and in lower case still works — once.
    const typed = code.code.replace('-', '').toLowerCase();
    const body = { code: typed, name: 'Laptop', platform: 'linux' };
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: body,
    });
    expect(first.statusCode).toBe(201);
    expect(first.json<Body>().token.length).toBeGreaterThanOrEqual(43);
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: body,
    });
    expect(again.json<Body>().error.code).toBe('invalid_pairing_code');

    const late = (
      await app.inject({ method: 'POST', url: '/api/v1/devices/pairing-codes', headers: auth })
    ).json<{ code: string }>();
    await database.sql`update device_pairing_codes set expires_at = now() - interval '1 second' where used_at is null`;
    const expired = await app.inject({
      method: 'POST',
      url: '/api/v1/devices/pair',
      headers: csrf,
      payload: { ...body, code: late.code },
    });
    expect(expired.statusCode).toBe(400);

    // The token is stored only as a hash.
    const [row] = await database.sql`select token_hash from devices`;
    expect(row?.token_hash).not.toBe(first.json<Body>().token);
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('shows a connected agent with its folders and relays file access within them', async () => {
    const { device, token } = await pair();
    expect((await get('/api/v1/devices')).json<Body>().devices[0]).toMatchObject({
      name: 'Studio PC',
      online: false,
    });

    await connect(token);
    // "Last seen" is written just after the agent is told it is online: wait for it.
    let listed = (await get('/api/v1/devices')).json<Body>().devices[0];
    for (let i = 0; i < 40 && !listed?.lastSeenAt; i++) {
      await new Promise((r) => setTimeout(r, 25));
      listed = (await get('/api/v1/devices')).json<Body>().devices[0];
    }
    expect(listed).toMatchObject({
      online: true,
      agentVersion: AGENT_VERSION,
      roots: [{ name: 'vault', path: vault }],
    });
    expect(listed?.lastSeenAt).not.toBeNull();

    const files = await get(`/api/v1/devices/${device.id}/files?root=vault`);
    expect(files.statusCode).toBe(200);
    expect(files.json<Body>().entries.map((e: { name: string }) => e.name)).toEqual(['Projects']);

    const file = await get(`/api/v1/devices/${device.id}/file?root=vault&path=Projects/Plan.md`);
    expect(file.json<Body>()).toMatchObject({
      path: 'Projects/Plan.md',
      content: expect.stringContaining('[[Roadmap]]') as unknown,
    });

    for (const [p, code] of [
      ['../outside.txt', 'outside_root'],
      ['.env', 'excluded'],
    ] as const) {
      const res = await get(
        `/api/v1/devices/${device.id}/file?root=vault&path=${encodeURIComponent(p)}`,
      );
      expect(res.statusCode).toBe(403);
      expect(res.json<Body>().error.code).toBe(code);
    }
    expect(
      (await get(`/api/v1/devices/${device.id}/file?root=other&path=x`)).json<Body>().error.code,
    ).toBe('unknown_root');

    const audit =
      await database.sql`select action, metadata from audit_events where action like 'local.%' or action like 'device.%' order by created_at`;
    expect(audit.map((a) => a.action as string)).toEqual([
      'device.pair',
      'local.list',
      'local.read',
      'local.denied',
      'local.denied',
    ]);
    // Paths are audited; file contents never are.
    expect(JSON.stringify(audit)).not.toContain('[[Roadmap]]');
  });

  it('sends any allowed file in chunks as bytes, with safe headers (M44)', async () => {
    const { device, token } = await pair();
    await connect(token);
    // Over two chunks of 2 MB.
    const model = randomBytes(5 * 1024 * 1024 + 123);
    await writeFile(path.join(vault, 'Projects', 'Chair model.glb'), model);
    const res = await get(
      `/api/v1/devices/${device.id}/file/raw?root=vault&path=${encodeURIComponent('Projects/Chair model.glb')}`,
    );
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(model)).toBe(true);
    expect(res.headers['content-type']).toBe('model/gltf-binary');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-disposition']).toContain('attachment');

    const other = await get(
      `/api/v1/devices/${device.id}/file/raw?root=vault&path=Projects/Plan.md`,
    );
    expect(other.headers['content-type']).toBe('application/octet-stream');
    const secret = await get(`/api/v1/devices/${device.id}/file/raw?root=vault&path=.env`);
    expect(secret.json<Body>().error.code).toBe('excluded');
    const audit =
      await database.sql`select action, metadata from audit_events where action like 'local.%' order by created_at`;
    expect(audit.map((a) => a.action as string)).toEqual([
      'local.read',
      'local.read',
      'local.denied',
    ]);
    expect(audit[0]!.metadata).toMatchObject({
      path: 'Projects/Chair model.glb',
      bytes: model.length,
    });
    await rm(path.join(vault, 'Projects', 'Chair model.glb'));
  });

  it('asks to update an agent that cannot send files in chunks', async () => {
    const { device, token } = await pair();
    const ws = new WebSocket(`${serverUrl.replace('http', 'ws')}/api/v1/agent/connect`);
    const welcomed = new Promise<void>((r) => ws.addEventListener('message', () => r()));
    ws.addEventListener('open', () =>
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: AGENT_PROTOCOL_VERSION,
          token,
          agentVersion: '0.0.1',
          platform: 'linux',
          roots: [{ name: 'vault', path: vault }],
        }),
      ),
    );
    await welcomed;
    const res = await get(`/api/v1/devices/${device.id}/file/raw?root=vault&path=Projects/Plan.md`);
    expect(res.statusCode).toBe(409);
    expect(res.json<Body>().error.code).toBe('agent_outdated');
    ws.close();
  });

  it('reports offline devices and unknown ids', async () => {
    const { device } = await pair();
    const offline = await get(`/api/v1/devices/${device.id}/files?root=vault`);
    expect(offline.statusCode).toBe(409);
    expect(offline.json<Body>().error.code).toBe('device_offline');
    const unknown = await get(
      '/api/v1/devices/00000000-0000-4000-8000-000000000000/files?root=vault',
    );
    expect(unknown.statusCode).toBe(404);
  });

  it('removing a device disconnects it and rejects its token', async () => {
    const { device, token } = await pair();
    const { agent } = await connect(token);
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${device.id}`,
      headers: auth,
    });
    expect(removed.statusCode).toBe(204);
    expect(await agent.done).toBe('unauthorized');
    expect((await get('/api/v1/devices')).json<Body>().devices).toEqual([]);

    // Reconnecting with the old token is refused straight away.
    const again = startAgent({ config: { serverUrl, token, roots: [], exclude: [] } });
    agents.push(again);
    expect(await again.done).toBe('unauthorized');
  });

  it('closes connections that send a bad hello', async () => {
    const ws = new WebSocket(`${serverUrl.replace('http', 'ws')}/api/v1/agent/connect`);
    const closed = new Promise<number>((r) => ws.addEventListener('close', (e) => r(e.code)));
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'hello', token: 'x' })));
    expect(await closed).toBe(AGENT_CLOSE.protocolError);
  });

  it('a second agent with the same token takes over the connection', async () => {
    const { token } = await pair();
    const first = await connect(token);
    await connect(token);
    expect(await first.agent.done).toBe('replaced');
    expect((await get('/api/v1/devices')).json<Body>().devices[0]?.online).toBe(true);
  });
});
