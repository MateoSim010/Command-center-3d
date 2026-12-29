import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import { createAnthropicAdapter } from '@acc/ai';
import {
  type MockAnthropic,
  type MockRequestBody,
  type MockTurn,
  startMockAnthropic,
} from '@acc/ai/testing';
import {
  type Research,
  type ResearchDetail,
  researchDetailResponseSchema,
  type ResearchMonitor,
} from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ResearchService } from '../src/modules/research/service.js';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/**
 * Phase 5 · M27 part 2: saving research as a note in a vault through the local agent, and
 * research repeated on a schedule, compared with the run before.
 */

type Failure = { error: { code: string; message: string } };

const database = createTestDatabase();
let web: Server;
let webHost: string;
let mock: MockAnthropic;
let app: FastifyInstance;
let auth: Record<string, string>;
let agent: RunningAgent | undefined;
let base: string;
let projectId: string;
let vaultId: string;
let plainId: string;
let research: ResearchService;
/** The page changes after the first read, to show up as "changed" in the next run. */
let pageVersion: number;

function resultsOf(body: MockRequestBody): number {
  return body.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result') : [],
  ).length;
}

const researcher = (body: MockRequestBody): MockTurn => {
  const n = resultsOf(body);
  if (n === 0) return { toolUses: [{ name: 'web_search', input: { query: 'coral' } }] };
  if (n === 1) {
    return { toolUses: [{ name: 'read_web_page', input: { url: `http://${webHost}/reef` } }] };
  }
  if (n === 2) {
    return {
      toolUses: [
        {
          name: 'submit_report',
          input: {
            title: 'Reef: status / outlook?',
            summary: 'The reef lost coral.',
            findings: [
              {
                claim: 'Coral was lost.',
                confidence: 'medium',
                citations: [{ source: 1, quote: 'The reef lost half of its coral' }],
              },
            ],
          },
        },
      ],
    };
  }
  return { text: 'Done.' };
};

describe.skipIf(!TEST_DATABASE_URL)('research notes and schedules (integration)', () => {
  beforeAll(async () => {
    await database.setup();
    web = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        `<title>Reef</title><p>The reef lost half of its coral.</p><p>Version ${pageVersion}.</p>`,
      );
    });
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    webHost = `127.0.0.1:${(web.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await database.close();
    await new Promise((r) => web.close(r));
  });

  beforeEach(async () => {
    await database.reset();
    pageVersion = 1;
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-research-notes-'));
    await mkdir(path.join(base, 'home', 'Vault'), { recursive: true });
    await mkdir(path.join(base, 'plain'), { recursive: true });
    mock = await startMockAnthropic({ turn: researcher });
    app = await buildTestApp(
      database.db,
      {},
      {
        adapters: [createAnthropicAdapter({ baseURL: mock.url, maxRetries: 0 })],
        researchFetch: (() =>
          Promise.resolve(
            Response.json({ results: [{ url: `http://${webHost}/reef`, title: 'Reef' }] }),
          )) as unknown as typeof fetch,
        researchWeb: { allowHosts: [webHost] },
        onResearch: (r) => (research = r),
      },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    await call('PUT', '/api/v1/providers/anthropic/connection', { apiKey: 'sk-ant-test-valid' });
    await call('PUT', '/api/v1/research/search-settings', {
      provider: 'searxng',
      baseUrl: 'http://127.0.0.1:8888',
    });

    const { code } = (await call('POST', '/api/v1/devices/pairing-codes')).json<{ code: string }>();
    const paired = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/devices/pair',
        headers: csrf,
        payload: { code, name: 'Laptop', platform: 'linux' },
      })
    ).json<{ device: { id: string }; token: string }>();
    let ready: () => void = () => {};
    const online = new Promise<void>((r) => (ready = r));
    agent = startAgent({
      config: {
        serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
        token: paired.token,
        roots: [
          { name: 'home', path: path.join(base, 'home'), notesWrite: true },
          { name: 'plain', path: path.join(base, 'plain') },
        ],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    projectId = (await call('POST', '/api/v1/projects', { name: 'Reefs' })).json<{
      project: { id: string };
    }>().project.id;
    const resource = async (root: string, p: string, kind: string, label: string) =>
      (
        await call('POST', `/api/v1/projects/${projectId}/resources`, {
          kind,
          deviceId: paired.device.id,
          root,
          path: p,
          label,
        })
      ).json<{ resource: { id: string } }>().resource.id;
    vaultId = await resource('home', 'Vault', 'obsidian', 'Vault');
    plainId = await resource('plain', '', 'folder', 'Plain');
  });
  afterEach(async () => {
    agent?.stop();
    await app.close();
    await mock.close();
    await rm(base, { recursive: true, force: true });
  });

  function call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: auth,
      ...(payload !== undefined && { payload: payload as Record<string, unknown> }),
    });
  }

  async function settled(id: string): Promise<ResearchDetail> {
    for (let i = 0; i < 200; i++) {
      const d = researchDetailResponseSchema.parse(
        (await call('GET', `/api/v1/research/${id}`)).json(),
      );
      if (d.research.run.status !== 'running') return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('research did not finish');
  }

  async function finishedResearch(): Promise<ResearchDetail> {
    const id = (
      await call('POST', '/api/v1/research', { projectId, question: 'How is the reef?' })
    ).json<{ research: { id: string } }>().research.id;
    return settled(id);
  }

  it('saves the report as a new note in the vault, never over another one', async () => {
    const d = await finishedResearch();
    const date = d.research.createdAt.slice(0, 10);
    const saved = await call('POST', `/api/v1/research/${d.research.id}/note`, {
      resourceId: vaultId,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<{ research: Research }>().research.savedNote).toEqual({
      resourceId: vaultId,
      path: `Research/${date} Reef status outlook.md`,
    });
    const file = path.join(base, 'home', 'Vault', 'Research', `${date} Reef status outlook.md`);
    const content = await readFile(file, 'utf8');
    expect(content).toMatch(/^---\ntitle: "Reef: status \/ outlook\?"/);
    expect(content).toContain('[1] “The reef lost half of its coral” ✓');

    const again = await call('POST', `/api/v1/research/${d.research.id}/note`, {
      resourceId: vaultId,
    });
    expect(again.json<{ research: Research }>().research.savedNote?.path).toBe(
      `Research/${date} Reef status outlook 2.md`,
    );
    expect(await readFile(file, 'utf8')).toBe(content);
    expect(await readdir(path.join(base, 'home', 'Vault', 'Research'))).toHaveLength(2);

    const audit = await database.db.select().from(schema.auditEvents);
    expect(audit.filter((a) => a.action === 'research.save_note')).toHaveLength(2);
  });

  it('refuses a folder where saving notes is off, another project’s folder, or no report', async () => {
    const d = await finishedResearch();
    const off = await call('POST', `/api/v1/research/${d.research.id}/note`, {
      resourceId: plainId,
    });
    expect(off.statusCode).toBe(409);
    expect(off.json<Failure>().error.code).toBe('notes_write_off');
    expect(off.json<Failure>().error.message).toContain('acc-agent notes-write plain on');
    expect(await readdir(path.join(base, 'plain'))).toEqual([]);

    const other = (await call('POST', '/api/v1/projects', { name: 'Other' })).json<{
      project: { id: string };
    }>().project.id;
    const otherVault = (
      await call('POST', `/api/v1/projects/${other}/resources`, {
        kind: 'obsidian',
        deviceId: (await database.db.select().from(schema.devices))[0]?.id,
        root: 'home',
        path: '',
        label: 'Home',
      })
    ).json<{ resource: { id: string } }>().resource.id;
    const elsewhere = await call('POST', `/api/v1/research/${d.research.id}/note`, {
      resourceId: otherVault,
    });
    expect(elsewhere.statusCode).toBe(404);

    // A run without a report.
    mock.options.turn = () => ({ text: 'Nothing found.' });
    const empty = await finishedResearch();
    const none = await call('POST', `/api/v1/research/${empty.research.id}/note`, {
      resourceId: vaultId,
    });
    expect(none.json<Failure>().error.code).toBe('no_report');
  });

  it('repeats research on a schedule and compares it with the run before', async () => {
    const first = await finishedResearch();
    const set = await call('PUT', `/api/v1/research/${first.research.id}/monitor`, {
      every: 'daily',
    });
    const monitor = set.json<{ monitor: ResearchMonitor }>().monitor;
    expect(monitor).toMatchObject({ every: 'daily', question: 'How is the reef?', runs: 1 });
    const due = new Date(monitor.nextRunAt).getTime();
    expect(due - Date.now()).toBeGreaterThan(23 * 3600_000);

    // Not due yet: nothing starts.
    expect(await research.runDueMonitors(new Date())).toBe(0);

    // A day later the page has changed.
    pageVersion = 2;
    expect(await research.runDueMonitors(new Date(due + 60_000))).toBe(1);
    const list = (await call('GET', '/api/v1/research')).json<{ research: Research[] }>().research;
    expect(list).toHaveLength(2);
    const second = await settled(list[0]!.id);
    expect(second.research.monitorId).toBe(monitor.id);
    expect(second.comparison).toMatchObject({
      previousId: first.research.id,
      newSources: 0,
      changedSources: 1,
      goneSources: 0,
    });
    expect(second.sources[0]?.change).toBe('changed');
    expect(second.monitor?.runs).toBe(2);
    const started = (await database.db.select().from(schema.auditEvents)).filter(
      (a) => a.action === 'research.start',
    );
    expect(started.at(-1)).toMatchObject({ actorType: 'system', actorId: monitor.id });

    // A start that cannot happen is kept as the schedule's last error, and moves on.
    await call('DELETE', '/api/v1/research/search-settings');
    const later = new Date(monitor.nextRunAt).getTime() + 3 * 86_400_000;
    expect(await research.runDueMonitors(new Date(later))).toBe(0);
    const [withError] = (await call('GET', '/api/v1/research-monitors')).json<{
      monitors: ResearchMonitor[];
    }>().monitors;
    expect(withError?.lastError).toBe('Choose a search service first.');
    expect(new Date(withError!.nextRunAt).getTime()).toBeGreaterThan(later);

    // Stopping keeps the history: the second run still compares with the first.
    expect((await call('DELETE', `/api/v1/research-monitors/${monitor.id}`)).statusCode).toBe(204);
    expect(
      (await call('GET', '/api/v1/research-monitors')).json<{ monitors: unknown[] }>().monitors,
    ).toEqual([]);
    expect(await research.runDueMonitors(new Date(later + 30 * 86_400_000))).toBe(0);
    const after = await settled(second.research.id);
    expect(after.comparison?.previousId).toBe(first.research.id);
    expect(after.monitor).toBeNull();
  });

  it('turns a schedule off from the research, and on again', async () => {
    const first = await finishedResearch();
    await call('PUT', `/api/v1/research/${first.research.id}/monitor`, { every: 'weekly' });
    const off = await call('PUT', `/api/v1/research/${first.research.id}/monitor`, { every: null });
    expect(off.json<{ monitor: null }>().monitor).toBeNull();
    const on = await call('PUT', `/api/v1/research/${first.research.id}/monitor`, {
      every: 'daily',
    });
    expect(on.json<{ monitor: ResearchMonitor }>().monitor.every).toBe('daily');
    expect(
      (await call('GET', '/api/v1/research-monitors')).json<{ monitors: unknown[] }>().monitors,
    ).toHaveLength(1);
  });
});
