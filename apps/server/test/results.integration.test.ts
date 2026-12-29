import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import type { ResultDetail, ResultSummary } from '@acc/contracts';
import { schema } from '@acc/db';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';

/** Phase 7 · M45: results with versions, comparing, approval and export. */

type Failure = { error: { code: string } };

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let me: string;
let projectId: string;
let base: string;
let vault: string;
let agent: RunningAgent | undefined;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: auth, ...(payload && { payload }) });
const save = async (body: object) => call('POST', '/api/v1/results', body);
const detailOf = (res: { json: <T>() => T }) => res.json<{ result: ResultDetail }>().result;

async function reply(content: string) {
  const [c] = await database.db
    .insert(schema.conversations)
    .values({ ownerId: me, projectId, title: 'Planning' })
    .returning();
  const [m] = await database.db
    .insert(schema.messages)
    .values({ conversationId: c!.id, role: 'assistant', content })
    .returning();
  return m!.id;
}

describe.skipIf(!TEST_DATABASE_URL)('results (integration)', () => {
  beforeAll(async () => {
    await database.setup();
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-results-'));
    vault = path.join(base, 'Work');
    await mkdir(vault, { recursive: true });
  });
  afterAll(async () => {
    await database.close();
    await rm(base, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await database.reset();
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
    me = (await call('GET', '/api/v1/auth/me')).json<{ user: { id: string } }>().user.id;
    projectId = (await call('POST', '/api/v1/projects', { name: 'Shop' })).json<{
      project: { id: string };
    }>().project.id;
  });
  afterEach(async () => {
    agent?.stop();
    agent = undefined;
    await app.close();
  });

  it('keeps a reply with versions: edit, compare, approve, export', async () => {
    const id = await reply('# Launch plan\n\n- Week 1: site\n- Week 2: mail');
    const created = await save({ source: { type: 'message', id } });
    expect(created.statusCode).toBe(201);
    const r = detailOf(created);
    expect(r).toMatchObject({
      title: 'Launch plan',
      kind: 'document',
      origin: 'generated',
      projectId,
      projectName: 'Shop',
      versions: 1,
      approvedVersion: null,
    });
    expect(r.history[0]).toMatchObject({
      version: 1,
      source: { type: 'message', label: 'Planning' },
    });

    const edited = detailOf(
      await call('POST', `/api/v1/results/${r.id}/versions`, {
        content: '# Launch plan\n\n- Week 1: site\n- Week 2: mail\n- Week 3: posts',
        note: 'Added week 3',
      }),
    );
    expect(edited.history.map((v) => v.version)).toEqual([2, 1]);
    expect(edited.history[0]).toMatchObject({ note: 'Added week 3', source: { type: 'edit' } });

    const approved = detailOf(await call('PUT', `/api/v1/results/${r.id}/versions/2/approval`));
    expect(approved.approvedVersion).toBe(2);
    expect(approved.history[0]!.approvedAt).not.toBeNull();

    const file = await call('GET', `/api/v1/results/${r.id}/versions/1/content`);
    expect(file.headers['content-type']).toContain('text/markdown');
    expect(file.headers['content-disposition']).toContain('Launch-plan-v1.md');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.body).toBe('# Launch plan\n\n- Week 1: site\n- Week 2: mail');

    // A later reply saved as a new version of the same result.
    const again = detailOf(
      await save({
        source: { type: 'message', id: await reply('# Launch plan v2') },
        resultId: r.id,
      }),
    );
    expect(again.versions).toBe(3);
    // A chart is another kind: not a version of a document.
    const chart = await reply(
      '```chart\n{"type":"bar","x":["A"],"series":[{"name":"S","values":[1]}]}\n```',
    );
    expect(
      (await save({ source: { type: 'message', id: chart }, resultId: r.id })).json<Failure>().error
        .code,
    ).toBe('kind_mismatch');
    expect(detailOf(await save({ source: { type: 'message', id: chart } })).kind).toBe('chart');

    const list = (await call('GET', `/api/v1/results?projectId=${projectId}`)).json<{
      results: ResultSummary[];
    }>().results;
    expect(list).toHaveLength(2);
    expect(
      (await call('GET', '/api/v1/results?kind=chart')).json<{ results: unknown[] }>().results,
    ).toHaveLength(1);

    const audit = (await database.db.select().from(schema.auditEvents)).map((e) => e.action);
    expect(audit).toEqual(
      expect.arrayContaining(['result.save', 'result.edit', 'result.approve', 'result.export']),
    );
    expect((await call('DELETE', `/api/v1/results/${r.id}`)).statusCode).toBe(204);
    expect((await call('GET', `/api/v1/results/${r.id}`)).statusCode).toBe(404);
  });

  it('saves only finished replies and runs of the owner, taking content from the source', async () => {
    const [run] = await database.db
      .insert(schema.agentRuns)
      .values({
        ownerId: me,
        projectId,
        agentName: 'Writer',
        task: 'Write a summary',
        status: 'succeeded',
        maxSteps: 5,
        budgetUsd: 1,
        result: 'The summary.',
      })
      .returning();
    const r = detailOf(await save({ source: { type: 'run', id: run!.id }, title: 'Summary' }));
    expect(r).toMatchObject({ title: 'Summary', kind: 'document' });
    expect(r.history[0]!.content).toBe('The summary.');
    const unknown = await save({
      source: { type: 'message', id: '00000000-0000-4000-8000-000000000000' },
    });
    expect(unknown.statusCode).toBe(404);
    // Content from the browser is not accepted as a source.
    const forged = await save({ source: { type: 'text', content: 'made up' } });
    expect(forged.statusCode).toBe(400);
  });

  it('keeps files from a computer read-only, and notices when they change', async () => {
    await writeFile(path.join(vault, 'prices.csv'), 'item,price\nmug,4\n');
    await writeFile(path.join(vault, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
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
        roots: [{ name: 'work', path: vault }],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    const deviceId = paired.device.id;

    const table = detailOf(
      await save({ source: { type: 'file', deviceId, root: 'work', path: 'prices.csv' } }),
    );
    expect(table).toMatchObject({
      kind: 'table',
      origin: 'input',
      title: 'prices.csv',
      projectId: null,
    });
    expect(table.history[0]).toMatchObject({
      content: 'item,price\nmug,4\n',
      file: { deviceName: 'Laptop', root: 'work', path: 'prices.csv' },
    });
    const edit = await call('POST', `/api/v1/results/${table.id}/versions`, { content: 'x' });
    expect(edit.json<Failure>().error.code).toBe('read_only');

    const image = detailOf(
      await save({ source: { type: 'file', deviceId, root: 'work', path: 'logo.png' } }),
    );
    expect(image).toMatchObject({ kind: 'image', origin: 'input' });
    expect(image.history[0]!.content).toBeNull();
    const bytes = await call('GET', `/api/v1/results/${image.id}/versions/1/content`);
    expect(bytes.headers['content-type']).toBe('image/png');
    expect(bytes.headers['content-security-policy']).toContain('sandbox');
    expect(bytes.rawPayload.length).toBe(7);

    await writeFile(path.join(vault, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
    const refused = await call('GET', `/api/v1/results/${image.id}/versions/1/content`);
    expect(refused.json<Failure>().error.code).toBe('file_changed');
    const preview = await call('GET', `/api/v1/results/${image.id}/versions/1/content?preview=1`);
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['x-acc-changed']).toBe('1');
  });
});
