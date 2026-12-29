import { mkdir, mkdtemp, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import {
  type KnowledgeDocument,
  type Resource,
  type SearchHit,
  SNIPPET_MARK,
  type SyncResult,
} from '@acc/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

interface Body {
  error: { code: string };
  resource: Resource;
  resources: Resource[];
  result: SyncResult;
  document: KnowledgeDocument;
  results: SearchHit[];
  project: { id: string };
}

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let base: string;
let vault: string;
let agent: RunningAgent | undefined;
let deviceId: string;

async function writeNotes() {
  await rm(vault, { recursive: true, force: true });
  await mkdir(path.join(vault, 'Notes', '.obsidian'), { recursive: true });
  await mkdir(path.join(vault, 'Notes', 'Sub'), { recursive: true });
  await writeFile(
    path.join(vault, 'Notes', 'Plan.md'),
    '---\ntitle: Relaunch plan\ntags: [launch]\n---\nThe plan follows the [[Roadmap]]. #website\n',
  );
  await writeFile(
    path.join(vault, 'Notes', 'Sub', 'Roadmap.md'),
    '# Roadmap\n\nMilestones for the relaunch; see [[Plan|the plan]].\n',
  );
  await writeFile(
    path.join(vault, 'Notes', 'Dutch.md'),
    '# Risico’s\n\nDe lanceringen van de website worden vertraagd door de leverancier.\n',
  );
  await writeFile(path.join(vault, 'Notes', '.obsidian', 'workspace.md'), 'editor state');
  await writeFile(path.join(vault, 'Notes', 'image.png'), Buffer.from([1, 2, 3]));
  await writeFile(path.join(vault, 'Notes', 'huge.md'), Buffer.alloc(1024 * 1024 + 1, 'a'));
}

describe.skipIf(!TEST_DATABASE_URL)(
  'linked resources and knowledge (integration, real agent)',
  () => {
    beforeAll(async () => {
      await database.setup();
      base = await mkdtemp(path.join(os.tmpdir(), 'acc-knowledge-'));
      vault = path.join(base, 'Vault');
    });
    afterAll(async () => {
      await database.close();
      await rm(base, { recursive: true, force: true });
    });
    beforeEach(async () => {
      await database.reset();
      await writeNotes();
      app = await buildTestApp(database.db);
      await app.listen({ host: '127.0.0.1', port: 0 });
      auth = await signedIn(app);
      const code = (
        await app.inject({ method: 'POST', url: '/api/v1/devices/pairing-codes', headers: auth })
      ).json<{ code: string }>().code;
      const paired = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/devices/pair',
          headers: csrf,
          payload: { code, name: 'Laptop', platform: 'linux' },
        })
      ).json<{ device: { id: string }; token: string }>();
      deviceId = paired.device.id;
      let ready: () => void = () => {};
      const online = new Promise<void>((r) => (ready = r));
      agent = startAgent({
        config: {
          serverUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`,
          token: paired.token,
          roots: [{ name: 'vault', path: vault }],
          exclude: [],
        },
        onStatus: (s) => s === 'online' && ready(),
      });
      await online;
    });
    afterEach(async () => {
      agent?.stop();
      await app.close();
    });

    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers: auth, ...(payload && { payload }) });

    async function project(name: string) {
      return (await call('POST', '/api/v1/projects', { name })).json<Body>().project.id;
    }
    async function link(projectId: string, extra: object = {}) {
      return call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'obsidian',
        deviceId,
        root: 'vault',
        path: 'Notes',
        label: 'Vault notes',
        ...extra,
      });
    }

    it('links only existing folders inside an allowed root, once', async () => {
      const p = await project('Website relaunch');
      const res = await link(p);
      expect(res.statusCode).toBe(201);
      expect(res.json<Body>().resource).toMatchObject({
        kind: 'obsidian',
        deviceName: 'Laptop',
        path: 'Notes',
        syncStatus: 'never',
      });
      expect((await link(p)).statusCode).toBe(409);
      expect((await link(p, { path: 'Missing' })).json<Body>().error.code).toBe('not_found');
      expect((await link(p, { path: '../elsewhere' })).statusCode).toBe(400);
      expect((await link(p, { root: 'other' })).json<Body>().error.code).toBe('unknown_root');
      expect(
        (await call('GET', `/api/v1/projects/${p}/resources`)).json<Body>().resources,
      ).toHaveLength(1);
    });

    it('syncs notes, detects changes and removals, and keeps files untouched', async () => {
      const p = await project('Website relaunch');
      const r = (await link(p)).json<Body>().resource;

      const first = (await call('POST', `/api/v1/resources/${r.id}/sync`)).json<Body>();
      expect(first.result).toEqual({
        added: 3,
        updated: 0,
        removed: 0,
        unchanged: 0,
        skipped: 1, // huge.md
        truncated: false,
      });
      expect(first.resource).toMatchObject({ syncStatus: 'partial', documentCount: 3 });

      const again = (await call('POST', `/api/v1/resources/${r.id}/sync`)).json<Body>();
      expect(again.result).toMatchObject({ added: 0, updated: 0, unchanged: 3 });

      const plan = path.join(vault, 'Notes', 'Plan.md');
      await writeFile(plan, '# Relaunch plan v2\n\nNow without links.\n');
      await utimes(plan, new Date(), new Date(Date.now() + 5000));
      await unlink(path.join(vault, 'Notes', 'Sub', 'Roadmap.md'));
      const third = (await call('POST', `/api/v1/resources/${r.id}/sync`)).json<Body>();
      expect(third.result).toMatchObject({ added: 0, updated: 1, removed: 1, unchanged: 1 });

      // Unlinking removes the index, never the files.
      expect((await call('DELETE', `/api/v1/resources/${r.id}`)).statusCode).toBe(204);
      const [{ count } = { count: -1 }] = await database.sql<
        { count: number }[]
      >`select count(*)::int as count from knowledge_documents`;
      expect(count).toBe(0);
      expect((await stat(plan)).isFile()).toBe(true);

      const actions = await database.sql<
        { action: string }[]
      >`select action from audit_events where action like 'resource.%' order by created_at`;
      expect(actions.map((a) => a.action)).toEqual([
        'resource.link',
        'resource.sync',
        'resource.sync',
        'resource.sync',
        'resource.unlink',
      ]);
    });

    it('shows a note with frontmatter, resolved links and backlinks', async () => {
      const p = await project('Website relaunch');
      const r = (await link(p)).json<Body>().resource;
      await call('POST', `/api/v1/resources/${r.id}/sync`);

      const doc = (
        await call('GET', `/api/v1/resources/${r.id}/document?path=Plan.md`)
      ).json<Body>().document;
      expect(doc).toMatchObject({
        title: 'Relaunch plan',
        tags: expect.arrayContaining(['launch', 'website']) as unknown,
        frontmatter: { title: 'Relaunch plan' },
        links: [{ target: 'roadmap', path: 'Sub/Roadmap.md' }],
        backlinks: [{ path: 'Sub/Roadmap.md', title: 'Roadmap' }],
      });
      const missing = await call('GET', `/api/v1/resources/${r.id}/document?path=Nope.md`);
      expect(missing.statusCode).toBe(404);
    });

    it('searches in English and Dutch, scoped to a project unless asked otherwise', async () => {
      const p = await project('Website relaunch');
      const other = await project('Other');
      const r = (await link(p)).json<Body>().resource;
      await call('POST', `/api/v1/resources/${r.id}/sync`);

      const search = async (q: string, projectId?: string) =>
        (
          await call(
            'GET',
            `/api/v1/knowledge/search?${new URLSearchParams({ q, ...(projectId && { projectId }) }).toString()}`,
          )
        ).json<Body>().results;

      const milestones = await search('milestones', p);
      expect(milestones.map((h) => h.path)).toEqual(['Sub/Roadmap.md']);
      expect(milestones[0]?.snippet).toContain(
        `${SNIPPET_MARK.start}Milestones${SNIPPET_MARK.end}`,
      );
      expect(milestones[0]).toMatchObject({
        projectName: 'Website relaunch',
        resourceLabel: 'Vault notes',
      });

      // Dutch stemming: "lancering" finds "lanceringen".
      const dutch = await search('lancering', p);
      expect(dutch.map((h) => h.path)).toEqual(['Dutch.md']);
      expect(dutch[0]?.snippet).toContain(`${SNIPPET_MARK.start}lanceringen${SNIPPET_MARK.end}`);
      // The title weighs more than the body.
      expect((await search('relaunch', p))[0]?.path).toBe('Plan.md');

      expect(await search('milestones', other)).toEqual([]);
      expect((await search('milestones')).length).toBe(1);
    });

    it('reports an offline computer instead of syncing', async () => {
      const p = await project('Website relaunch');
      const r = (await link(p)).json<Body>().resource;
      agent?.stop();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const res = await call('POST', `/api/v1/resources/${r.id}/sync`);
      expect(res.statusCode).toBe(409);
      expect(res.json<Body>().error.code).toBe('device_offline');
      expect(
        (await call('GET', `/api/v1/projects/${p}/resources`)).json<Body>().resources[0],
      ).toMatchObject({
        syncStatus: 'error',
      });
    });
  },
);
