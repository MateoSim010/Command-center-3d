import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type RunningAgent, startAgent } from '@acc/agent';
import {
  type InstalledPlugin,
  type Plugin,
  PLUGIN_FORMAT,
  type PluginContents,
  pluginHashInput,
  type PluginPreview,
} from '@acc/contracts';
import { schema } from '@acc/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestDatabase, csrf, signedIn, TEST_DATABASE_URL } from './helpers.js';
import { type McpFixture, startMcpFixture } from './mcp-fixture.js';

/** Phase 6 · M41: plugins bundle agents, integration addresses and workflows. */

type Failure = { error: { code: string } };

const database = createTestDatabase();
let app: FastifyInstance;
let auth: Record<string, string>;
let mcp: McpFixture;
let agent: RunningAgent | undefined;
let base: string | undefined;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sealed = (p: PluginContents): Plugin => ({ ...p, hash: sha(pluginHashInput(p)) });
const HELLO = '// Says hello.\nconsole.log("::result::" + JSON.stringify("hello"));\n';

function sample(over: Partial<PluginContents> = {}): Plugin {
  return sealed({
    format: PLUGIN_FORMAT,
    name: 'shop-kit',
    version: '1.0.0',
    description: 'Shop helpers',
    agents: [
      {
        name: 'Shop clerk',
        description: 'Keeps the shop list',
        instructions: 'Use the shop tools.',
        tools: [],
        integrations: ['Shop'],
      },
      {
        name: 'Reader',
        description: '',
        instructions: 'Read notes and answer.',
        tools: ['search_notes', 'read_note'],
        integrations: [],
      },
    ],
    integrations: [{ name: 'Shop', url: mcp.url }],
    workflows: [],
    ...over,
  });
}

function call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  return app.inject({ method, url, headers: auth, ...(payload && { payload }) });
}
const inspect = async (plugin: unknown) => call('POST', '/api/v1/plugins/inspect', { plugin });
const preview = async (plugin: unknown) =>
  (await inspect(plugin)).json<{ preview: PluginPreview }>().preview;

describe.skipIf(!TEST_DATABASE_URL)('plugins (integration)', () => {
  beforeAll(() => database.setup());
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.reset();
    mcp = await startMcpFixture('test');
    app = await buildTestApp(database.db);
    await app.listen({ host: '127.0.0.1', port: 0 });
    auth = await signedIn(app);
  });
  afterEach(async () => {
    agent?.stop();
    agent = undefined;
    await app.close();
    await mcp.close();
    if (base) await rm(base, { recursive: true, force: true });
    base = undefined;
  });

  it('shows what a plugin adds and what to watch, and refuses damaged files', async () => {
    const plugin = sample();
    const p = await preview(plugin);
    expect(p).toMatchObject({ name: 'shop-kit', version: '1.0.0', installed: null });
    expect(p.agents.map((a) => a.installAs)).toEqual(['Shop clerk', 'Reader']);
    const codes = p.findings.map((f) => `${f.code}:${f.item}`);
    expect(codes).toEqual(expect.arrayContaining(['sends_to:Shop', 'reads_private:Reader']));
    expect(p.findings.find((f) => f.code === 'sends_to')!.detail).toBe(new URL(mcp.url).host);

    const edited = {
      ...plugin,
      agents: [{ ...plugin.agents[1]!, tools: ['write_file' as const] }],
    };
    expect((await inspect(edited)).json<Failure>().error.code).toBe('corrupt');
    expect((await inspect({ hello: 1 })).json<Failure>().error.code).toBe('bad_plugin');
    const unknownIntegration = sample({
      agents: [{ ...sample().agents[0]!, integrations: ['Nope'] }],
    });
    expect((await inspect(unknownIntegration)).json<Failure>().error.code).toBe('bad_plugin');
    // Nothing was added by looking.
    expect(await database.db.select().from(schema.integrations)).toHaveLength(0);
  });

  it('installs only what was approved, renames on a clash, and removes it again', async () => {
    // The owner has an agent called "Reader" already.
    await call('POST', '/api/v1/agents', {
      name: 'Reader',
      instructions: 'Mine.',
      tools: ['search_notes'],
    });
    const plugin = sample();
    const p = await preview(plugin);
    expect(p.agents[1]!.installAs).toBe('Reader (shop-kit)');
    expect(p.findings.some((f) => f.code === 'renamed' && f.item === 'Reader')).toBe(true);

    const wrong = await call('POST', '/api/v1/plugins', { plugin, approvedHash: '0'.repeat(64) });
    expect(wrong.json<Failure>().error.code).toBe('not_approved');

    const res = await call('POST', '/api/v1/plugins', { plugin, approvedHash: plugin.hash });
    expect(res.statusCode, res.body).toBe(201);
    const installed = res.json<{ plugin: InstalledPlugin }>().plugin;
    expect(installed.agents.map((a) => a.name).sort()).toEqual(['Reader (shop-kit)', 'Shop clerk']);
    expect(installed.integrations.map((i) => i.name)).toEqual(['Shop']);

    // The clerk is linked to the new integration; its tools start at "Ask first", with no token.
    const [integration] = await database.db.select().from(schema.integrations);
    expect(integration!.secretId).toBeNull();
    const [clerk] = await database.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.name, 'Shop clerk'));
    expect(clerk!.integrations).toEqual([integration!.id]);
    const permissions = Object.values(integration!.permissions ?? {});
    expect(permissions.every((v) => v === 'ask')).toBe(true);

    // Installed twice? No.
    const again = await call('POST', '/api/v1/plugins', { plugin, approvedHash: plugin.hash });
    expect(again.json<Failure>().error.code).toBe('plugin_installed');
    expect((await preview(plugin)).installed).toBe('1.0.0');

    const list = (await call('GET', '/api/v1/plugins')).json<{ plugins: InstalledPlugin[] }>();
    expect(list.plugins).toHaveLength(1);

    const removed = await call('DELETE', `/api/v1/plugins/${installed.id}`);
    expect(removed.statusCode).toBe(200);
    const left = await database.db.select({ name: schema.agents.name }).from(schema.agents);
    expect(left.map((a) => a.name)).toContain('Reader');
    expect(left.map((a) => a.name)).not.toContain('Shop clerk');
    expect(await database.db.select().from(schema.integrations)).toHaveLength(0);
    expect(await database.db.select().from(schema.plugins)).toHaveLength(0);

    const actions = (await database.db.select().from(schema.auditEvents)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['plugin.install', 'plugin.remove']));
  });

  it('refuses agents with a mix of tools the owner could not make either', async () => {
    for (const agentOver of [
      { tools: ['read_note' as const] },
      { tools: ['read_note' as const, 'web_search' as const], integrations: [] },
    ]) {
      const plugin = sample({ agents: [{ ...sample().agents[0]!, ...agentOver }] });
      expect((await inspect(plugin)).json<Failure>().error.code).toBe('bad_plugin');
    }
  });

  it('makes a plugin of own agents, integrations and workflows, without tokens; it installs', async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-plugins-'));
    const repo = path.join(base, 'app');
    await mkdir(path.join(repo, 'workflows'), { recursive: true });
    await writeFile(path.join(repo, 'workflows', 'hello.mjs'), HELLO);
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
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
        roots: [{ name: 'app', path: repo, workflows: true }],
        exclude: [],
      },
      onStatus: (s) => s === 'online' && ready(),
    });
    await online;
    const projectId = (await call('POST', '/api/v1/projects', { name: 'App' })).json<{
      project: { id: string };
    }>().project.id;
    const repositoryId = (
      await call('POST', `/api/v1/projects/${projectId}/resources`, {
        kind: 'repository',
        deviceId: paired.device.id,
        root: 'app',
        label: 'App repo',
      })
    ).json<{ resource: { id: string } }>().resource.id;

    const integrationId = (
      await call('POST', '/api/v1/integrations', {
        name: 'Shop',
        url: mcp.url,
        token: 'very-private-token-value',
      })
    ).json<{ integration: { id: string } }>().integration.id;
    const agentId = (
      await call('POST', '/api/v1/agents', {
        name: 'Clerk',
        instructions: 'Use the shop.',
        tools: [],
        integrations: [integrationId],
      })
    ).json<{ agent: { id: string } }>().agent.id;

    // An agent without its integration cannot be shared alone.
    const alone = await call('POST', '/api/v1/plugins/export', {
      name: 'my-kit',
      version: '0.1.0',
      agentIds: [agentId],
    });
    expect(alone.json<Failure>().error.code).toBe('bad_request');

    const made = await call('POST', '/api/v1/plugins/export', {
      name: 'my-kit',
      version: '0.1.0',
      description: 'Mine',
      agentIds: [agentId],
      integrationIds: [integrationId],
      workflows: [{ repositoryId, file: 'hello.mjs' }],
    });
    expect(made.statusCode).toBe(200);
    const plugin = made.json<{ plugin: Plugin }>().plugin;
    expect(JSON.stringify(plugin)).not.toContain('very-private-token-value');
    expect(plugin.hash).toBe(sha(pluginHashInput(plugin)));
    expect(plugin.agents[0]).toMatchObject({ name: 'Clerk', integrations: ['Shop'] });
    expect(plugin.workflows[0]).toMatchObject({ file: 'hello.mjs', hash: sha(HELLO) });

    // Install it elsewhere: here, as a copy with the workflow under a new name.
    await call('DELETE', `/api/v1/agents/${agentId}`);
    await call('DELETE', `/api/v1/integrations/${integrationId}`);
    const copy = sealed({
      ...plugin,
      workflows: [{ ...plugin.workflows[0]!, file: 'hello-copy.mjs' }],
    });
    const p = await preview(copy);
    expect(p.findings.some((f) => f.code === 'workflow')).toBe(false);
    const needsRepo = await call('POST', '/api/v1/plugins', {
      plugin: copy,
      approvedHash: copy.hash,
    });
    expect(needsRepo.json<Failure>().error.code).toBe('repository_needed');
    const res = await call('POST', '/api/v1/plugins', {
      plugin: copy,
      approvedHash: copy.hash,
      repositoryId,
    });
    expect(res.statusCode).toBe(201);
    const installed = res.json<{ plugin: InstalledPlugin }>().plugin;
    expect(installed.workflows).toEqual([{ repositoryId, file: 'hello-copy.mjs' }]);
    expect(await readFile(path.join(repo, 'workflows', 'hello-copy.mjs'), 'utf8')).toBe(HELLO);

    // Removing keeps the workflow file: it is the owner's file now.
    const removed = await call('DELETE', `/api/v1/plugins/${installed.id}`);
    expect(removed.json()).toEqual({ keptWorkflows: [{ repositoryId, file: 'hello-copy.mjs' }] });
    expect(await readFile(path.join(repo, 'workflows', 'hello-copy.mjs'), 'utf8')).toBe(HELLO);
  });

  it('takes back what it added when a step fails', async () => {
    // A workflow file that exists already cannot be written: the install fails half way.
    base = await mkdtemp(path.join(os.tmpdir(), 'acc-plugins-'));
    const plugin = sample({
      workflows: [
        {
          format: 'acc-workflow/1',
          file: 'x.mjs',
          language: 'javascript',
          description: null,
          content: HELLO,
          hash: sha(HELLO),
          exportedAt: new Date().toISOString(),
          triggers: [],
        },
      ],
    });
    const res = await call('POST', '/api/v1/plugins', {
      plugin,
      approvedHash: plugin.hash,
      repositoryId: '00000000-0000-4000-8000-000000000000',
    });
    expect(res.statusCode).toBe(404);
    expect(await database.db.select().from(schema.integrations)).toHaveLength(0);
    const names = (await database.db.select({ n: schema.agents.name }).from(schema.agents)).map(
      (a) => a.n,
    );
    expect(names).not.toContain('Shop clerk');
    expect(await database.db.select().from(schema.plugins)).toHaveLength(0);
  });
});
