import { createHash } from 'node:crypto';
import {
  exportPluginRequestSchema,
  type InstalledPlugin,
  inspectPlugin,
  installPluginRequestSchema,
  type Plugin,
  PLUGIN_FORMAT,
  type PluginContents,
  type PluginPreview,
  pluginHashInput,
  pluginSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AgentService } from '../agents/service.js';
import type { AuditService } from '../audit/service.js';
import type { IntegrationService } from '../integrations/service.js';
import type { WorkflowService } from '../workflows/service.js';

const { plugins, agents: agentTable, integrations: integrationTable } = schema;
type Row = typeof plugins.$inferSelect;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const hashPlugin = (p: PluginContents) => sha256(pluginHashInput(p));

export type PluginService = ReturnType<typeof createPluginService>;

/**
 * Plugins (Phase 6 · M41, TDR 0047): inspect a plugin file, install what it holds after the
 * owner's yes, remove it again, and make one from the owner's own agents, integrations and
 * workflows.
 */
export function createPluginService(deps: {
  db: Database;
  audit: AuditService;
  agents: Pick<AgentService, 'create' | 'remove' | 'get'>;
  integrations: Pick<IntegrationService, 'create' | 'remove' | 'get'>;
  workflows: Pick<WorkflowService, 'importWorkflow' | 'exportWorkflow'>;
}) {
  const { db, audit } = deps;

  /** Parses and checks a plugin file: its format and that its hash matches its contents. */
  function parse(input: unknown): Plugin {
    const result = pluginSchema.safeParse(input);
    if (!result.success) {
      const issue = result.error.issues[0];
      const where = issue?.path.join('.');
      throw new AppError(
        400,
        'bad_plugin',
        `This is not a valid Command Center plugin file${issue ? ` (${where ? `${where}: ` : ''}${issue.message})` : ''}`,
      );
    }
    const p = result.data;
    if (hashPlugin(p) !== p.hash) {
      throw new AppError(
        400,
        'corrupt',
        'The plugin file is damaged or was edited: its hash does not match',
      );
    }
    const names = new Set(p.integrations.map((i) => i.name));
    for (const a of p.agents) {
      const missing = a.integrations.find((n) => !names.has(n));
      if (missing) {
        throw new AppError(
          400,
          'bad_plugin',
          `Agent "${a.name}" uses "${missing}", which is not in the plugin`,
        );
      }
    }
    return p;
  }

  /** Names to install under: the plugin's own, or with the plugin's name when one is taken. */
  async function namesFor(ownerId: string, p: Plugin) {
    const [ownAgents, ownIntegrations] = await Promise.all([
      db.select({ name: agentTable.name }).from(agentTable).where(eq(agentTable.ownerId, ownerId)),
      db
        .select({ name: integrationTable.name })
        .from(integrationTable)
        .where(eq(integrationTable.ownerId, ownerId)),
    ]);
    const free = (taken: Set<string>, name: string, max: number) => {
      if (!taken.has(name.toLowerCase())) return name;
      const suffix = ` (${p.name})`;
      return `${name.slice(0, max - suffix.length)}${suffix}`;
    };
    const agentNames = new Set(ownAgents.map((a) => a.name.toLowerCase()));
    const integrationNames = new Set(ownIntegrations.map((i) => i.name.toLowerCase()));
    return {
      agents: p.agents.map((a) => free(agentNames, a.name, 80)),
      integrations: p.integrations.map((i) => free(integrationNames, i.name, 40)),
    };
  }

  async function installedRow(ownerId: string, name: string) {
    const [row] = await db
      .select()
      .from(plugins)
      .where(and(eq(plugins.ownerId, ownerId), eq(plugins.name, name)))
      .limit(1);
    return row ?? null;
  }

  async function preview(ownerId: string, input: unknown): Promise<PluginPreview> {
    const p = parse(input);
    const names = await namesFor(ownerId, p);
    const findings = inspectPlugin(p);
    p.agents.forEach((a, i) => {
      if (names.agents[i] !== a.name) {
        findings.push({
          code: 'renamed',
          severity: 'info',
          item: a.name,
          detail: names.agents[i]!,
        });
      }
    });
    p.integrations.forEach((x, i) => {
      if (names.integrations[i] !== x.name) {
        findings.push({
          code: 'renamed',
          severity: 'info',
          item: x.name,
          detail: names.integrations[i]!,
        });
      }
    });
    return {
      name: p.name,
      version: p.version,
      description: p.description,
      agents: p.agents.map((a, i) => ({
        name: a.name,
        installAs: names.agents[i]!,
        tools: a.tools,
      })),
      integrations: p.integrations.map((x, i) => ({
        name: x.name,
        installAs: names.integrations[i]!,
        url: x.url,
      })),
      workflows: p.workflows.map((w) => ({ file: w.file, language: w.language })),
      findings,
      installed: (await installedRow(ownerId, p.name))?.version ?? null,
    };
  }

  async function view(ownerId: string, rows: Row[]): Promise<InstalledPlugin[]> {
    const agentIds = rows.flatMap((r) => r.items.agents);
    const integrationIds = rows.flatMap((r) => r.items.integrations);
    const [a, i] = await Promise.all([
      agentIds.length
        ? db
            .select({ id: agentTable.id, name: agentTable.name })
            .from(agentTable)
            .where(and(eq(agentTable.ownerId, ownerId), inArray(agentTable.id, agentIds)))
        : [],
      integrationIds.length
        ? db
            .select({ id: integrationTable.id, name: integrationTable.name })
            .from(integrationTable)
            .where(
              and(
                eq(integrationTable.ownerId, ownerId),
                inArray(integrationTable.id, integrationIds),
              ),
            )
        : [],
    ]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      version: r.version,
      description: r.description,
      hash: r.hash,
      installedAt: r.installedAt.toISOString(),
      // Items the owner removed by hand since are left out.
      agents: a.filter((x) => r.items.agents.includes(x.id)),
      integrations: i.filter((x) => r.items.integrations.includes(x.id)),
      workflows: r.items.workflows,
    }));
  }

  async function list(ownerId: string): Promise<InstalledPlugin[]> {
    const rows = await db
      .select()
      .from(plugins)
      .where(eq(plugins.ownerId, ownerId))
      .orderBy(asc(plugins.name));
    return view(ownerId, rows);
  }

  /**
   * Installs a plugin the owner saw: the hash must be the one in their preview. Integrations
   * start with every tool at "Ask first" (as always) and without a token; workflow schedules
   * start switched off and each workflow version still needs approval before it runs. If a
   * step fails, what was already added is taken away again.
   */
  async function install(ownerId: string, input: unknown): Promise<InstalledPlugin> {
    const req = installPluginRequestSchema.parse(input);
    const p = parse(req.plugin);
    if (p.hash !== req.approvedHash) {
      throw new AppError(
        409,
        'not_approved',
        'This is not the plugin you looked at; inspect it again',
      );
    }
    if (await installedRow(ownerId, p.name)) {
      throw new AppError(
        409,
        'plugin_installed',
        `The plugin "${p.name}" is installed already; remove it first`,
      );
    }
    if (p.workflows.length && !req.repositoryId) {
      throw new AppError(400, 'repository_needed', 'Choose the repository its workflows go to');
    }
    const names = await namesFor(ownerId, p);
    const added = {
      agents: [] as string[],
      integrations: [] as string[],
      workflows: [] as { repositoryId: string; file: string }[],
    };
    try {
      const byName = new Map<string, string>();
      for (const [n, x] of p.integrations.entries()) {
        const created = await deps.integrations.create(ownerId, {
          name: names.integrations[n],
          url: x.url,
        });
        added.integrations.push(created.id);
        byName.set(x.name, created.id);
      }
      for (const [n, a] of p.agents.entries()) {
        const created = await deps.agents.create(ownerId, {
          name: names.agents[n],
          description: a.description,
          instructions: a.instructions,
          tools: a.tools,
          model: null,
          integrations: a.integrations.map((x) => byName.get(x)!),
        });
        added.agents.push(created.id);
      }
      for (const w of p.workflows) {
        const done = await deps.workflows.importWorkflow(ownerId, req.repositoryId!, {
          package: w,
        });
        added.workflows.push({ repositoryId: req.repositoryId!, file: done.file });
      }
    } catch (error) {
      await undo(ownerId, added);
      throw error;
    }
    const [row] = await db
      .insert(plugins)
      .values({
        ownerId,
        name: p.name,
        version: p.version,
        description: p.description,
        hash: p.hash,
        items: added,
      })
      .returning();
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'plugin.install',
      targetType: 'plugin',
      targetId: row!.id,
      metadata: {
        name: p.name,
        version: p.version,
        hash: p.hash,
        agents: added.agents.length,
        integrations: added.integrations.length,
        workflows: added.workflows.length,
      },
    });
    return (await view(ownerId, [row!]))[0]!;
  }

  async function undo(ownerId: string, items: Row['items']) {
    for (const id of items.agents) await deps.agents.remove(ownerId, id).catch(() => {});
    for (const id of items.integrations)
      await deps.integrations.remove(ownerId, id).catch(() => {});
  }

  /**
   * Removes the agents and integrations the plugin added. Workflow files stay in the repository
   * (they are the owner's files now); the answer lists them.
   */
  async function remove(
    ownerId: string,
    id: string,
  ): Promise<{ keptWorkflows: Row['items']['workflows'] }> {
    const [row] = await db
      .select()
      .from(plugins)
      .where(and(eq(plugins.id, id), eq(plugins.ownerId, ownerId)))
      .limit(1);
    if (!row) throw new AppError(404, 'not_found', 'Plugin not found');
    await undo(ownerId, row.items);
    await db.delete(plugins).where(eq(plugins.id, id));
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'plugin.remove',
      targetType: 'plugin',
      targetId: id,
      metadata: { name: row.name, version: row.version },
    });
    return { keptWorkflows: row.items.workflows };
  }

  /**
   * Makes a plugin of the owner's own agents, integrations and workflows. Never tokens, keys,
   * run history or trigger inputs: only definitions.
   */
  async function make(ownerId: string, input: unknown): Promise<Plugin> {
    const req = exportPluginRequestSchema.parse(input);
    const integrationsOut: Plugin['integrations'] = [];
    const nameOf = new Map<string, string>();
    for (const id of req.integrationIds) {
      const i = await deps.integrations.get(ownerId, id);
      if (i.kind !== 'mcp_http' || !i.url) {
        throw new AppError(
          400,
          'not_shareable',
          `"${i.name}" runs on a computer and cannot be shared`,
        );
      }
      integrationsOut.push({ name: i.name, url: i.url });
      nameOf.set(i.id, i.name);
    }
    const agentsOut: Plugin['agents'] = [];
    for (const id of req.agentIds) {
      const a = await deps.agents.get(ownerId, id);
      const missing = a.integrations.find((x) => !nameOf.has(x));
      if (missing) {
        throw new AppError(
          400,
          'bad_request',
          `"${a.name}" uses an integration that is not in the plugin; add it too`,
        );
      }
      agentsOut.push({
        name: a.name,
        description: a.description,
        instructions: a.instructions,
        tools: a.tools,
        integrations: a.integrations.map((x) => nameOf.get(x)!),
      });
    }
    const workflowsOut = [];
    for (const w of req.workflows) {
      workflowsOut.push(await deps.workflows.exportWorkflow(ownerId, w.repositoryId, w.file));
    }
    const contents: PluginContents = {
      format: PLUGIN_FORMAT,
      name: req.name,
      version: req.version,
      description: req.description,
      agents: agentsOut,
      integrations: integrationsOut,
      workflows: workflowsOut,
    };
    const plugin = { ...contents, hash: hashPlugin(contents) };
    await audit.record({
      actorType: 'user',
      actorId: ownerId,
      ownerId,
      action: 'plugin.export',
      targetType: 'plugin',
      metadata: { name: req.name, version: req.version, hash: plugin.hash },
    });
    return plugin;
  }

  return { preview, list, install, remove, make };
}
