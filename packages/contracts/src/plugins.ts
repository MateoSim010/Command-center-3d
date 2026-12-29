import { z } from 'zod';
import {
  AGENT_TOOLS,
  agentToolSchema,
  DESKTOP_MIX_MESSAGE,
  DESKTOP_TOOLS,
  INTEGRATION_MIX_MESSAGE,
  mixesDesktop,
  mixesIntegrations,
  mixesWebAndPrivate,
  WEB_MIX_MESSAGE,
  WEB_TOOLS,
} from './agents.js';
import { integrationUrlSchema } from './integrations.js';
import { inspectWorkflow, workflowPackageSchema } from './workflow-library.js';

/**
 * Plugins (Phase 6 · M41, spec §27 "plugin ecosystem"): a file that bundles agents, integration
 * templates and workflows, to share a way of working. Installing shows what it adds and what to
 * watch, and needs the owner's yes. Nothing in a plugin is trusted more than what the owner
 * makes themselves.
 */

export const PLUGIN_FORMAT = 'acc-plugin/1';
export const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** The same rules as an agent the owner makes: a plugin never gets a mix they could not make. */
export const pluginAgentSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(300).default(''),
    instructions: z.string().trim().min(1).max(20_000),
    tools: z
      .array(agentToolSchema)
      .max(AGENT_TOOLS.length)
      .refine((t) => new Set(t).size === t.length, 'Each tool once')
      .refine((t) => !mixesWebAndPrivate(t), WEB_MIX_MESSAGE)
      .refine((t) => !mixesDesktop(t), DESKTOP_MIX_MESSAGE),
    /** Names of integrations in the same plugin. */
    integrations: z
      .array(z.string())
      .max(10)
      .refine((n) => new Set(n).size === n.length, 'Each integration once')
      .default([]),
  })
  .refine((a) => !mixesIntegrations(a.tools, a.integrations), {
    message: INTEGRATION_MIX_MESSAGE,
    path: ['integrations'],
  });
export type PluginAgent = z.infer<typeof pluginAgentSchema>;

/** Only an address: a token is never part of a plugin, the owner adds their own. */
export const pluginIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(40),
  url: integrationUrlSchema,
});

export const pluginSchema = z.object({
  format: z.literal(PLUGIN_FORMAT),
  name: z.string().regex(PLUGIN_NAME_PATTERN),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.string().trim().max(500).default(''),
  agents: z.array(pluginAgentSchema).max(20).default([]),
  integrations: z.array(pluginIntegrationSchema).max(10).default([]),
  workflows: z.array(workflowPackageSchema).max(20).default([]),
  /** SHA-256 of the contents (see pluginHash): shows the file was not damaged or edited. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Plugin = z.infer<typeof pluginSchema>;
export type PluginContents = Omit<Plugin, 'hash'>;

/** What the hash covers, in a fixed order. */
export const pluginHashInput = (p: PluginContents) =>
  JSON.stringify([
    p.format,
    p.name,
    p.version,
    p.description,
    p.agents,
    p.integrations,
    p.workflows,
  ]);

// ── Inspection ─────────────────────────────────────────────────────────────────────────────────

export const PLUGIN_FINDINGS = {
  changes_files: 'warning',
  desktop: 'warning',
  reads_private: 'info',
  web: 'info',
  sends_to: 'info',
  workflow: 'warning',
  renamed: 'info',
} as const;
export type PluginFindingCode = keyof typeof PLUGIN_FINDINGS;

export const pluginFindingSchema = z.object({
  code: z.enum(Object.keys(PLUGIN_FINDINGS) as [PluginFindingCode, ...PluginFindingCode[]]),
  severity: z.enum(['info', 'warning', 'danger']),
  /** The agent, integration or workflow it is about. */
  item: z.string(),
  /** A short fact: a host, a tool list, a workflow finding code. */
  detail: z.string(),
});
export type PluginFinding = z.infer<typeof pluginFindingSchema>;

const CHANGE_TOOLS = ['write_file', 'edit_file', 'delete_file', 'run_check'];
const PRIVATE_TOOLS = AGENT_TOOLS.filter(
  (t) =>
    !(WEB_TOOLS as readonly string[]).includes(t) &&
    !(DESKTOP_TOOLS as readonly string[]).includes(t) &&
    !CHANGE_TOOLS.includes(t) &&
    t !== 'submit_report',
);

/** Facts about a plugin's contents, for the owner to read before installing. */
export function inspectPlugin(p: PluginContents): PluginFinding[] {
  const out: PluginFinding[] = [];
  const add = (code: PluginFindingCode, item: string, detail: string) =>
    out.push({ code, severity: PLUGIN_FINDINGS[code], item, detail });
  for (const a of p.agents) {
    const has = (list: readonly string[]) => a.tools.filter((t) => list.includes(t));
    if (has(CHANGE_TOOLS).length) add('changes_files', a.name, has(CHANGE_TOOLS).join(', '));
    if (has(DESKTOP_TOOLS).length) add('desktop', a.name, has(DESKTOP_TOOLS).join(', '));
    if (has(PRIVATE_TOOLS).length) add('reads_private', a.name, has(PRIVATE_TOOLS).join(', '));
    if (has(WEB_TOOLS).length) add('web', a.name, has(WEB_TOOLS).join(', '));
  }
  for (const i of p.integrations) {
    const host = /^https?:\/\/([^/?#]+)/i.exec(i.url)?.[1] ?? i.url;
    add('sends_to', i.name, host);
  }
  for (const w of p.workflows) {
    for (const f of inspectWorkflow(w.content, w.language)) {
      out.push({ code: 'workflow', severity: f.severity, item: w.file, detail: f.code });
    }
  }
  return out;
}

// ── API ────────────────────────────────────────────────────────────────────────────────────────

export const installedPluginSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  hash: z.string(),
  installedAt: z.iso.datetime(),
  agents: z.array(z.object({ id: z.uuid(), name: z.string() })),
  integrations: z.array(z.object({ id: z.uuid(), name: z.string() })),
  workflows: z.array(z.object({ repositoryId: z.uuid(), file: z.string() })),
});
export type InstalledPlugin = z.infer<typeof installedPluginSchema>;

export const inspectPluginRequestSchema = z.object({ plugin: z.unknown() });
export const pluginPreviewSchema = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string(),
  agents: z.array(
    z.object({ name: z.string(), installAs: z.string(), tools: z.array(z.string()) }),
  ),
  integrations: z.array(z.object({ name: z.string(), installAs: z.string(), url: z.string() })),
  workflows: z.array(z.object({ file: z.string(), language: z.string() })),
  findings: z.array(pluginFindingSchema),
  /** Set when a plugin of this name is installed already. */
  installed: z.string().nullable(),
});
export type PluginPreview = z.infer<typeof pluginPreviewSchema>;
export const pluginPreviewResponseSchema = z.object({ preview: pluginPreviewSchema });

export const installPluginRequestSchema = z.object({
  plugin: z.unknown(),
  /** Where its workflows go: a repository of the owner's (needed when it has workflows). */
  repositoryId: z.uuid().optional(),
  /** The hash the owner saw in the preview: what is installed is what was inspected. */
  approvedHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export const installedPluginResponseSchema = z.object({ plugin: installedPluginSchema });
export const listPluginsResponseSchema = z.object({ plugins: z.array(installedPluginSchema) });

export const exportPluginRequestSchema = z.object({
  name: z.string().regex(PLUGIN_NAME_PATTERN),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.string().trim().max(500).default(''),
  agentIds: z.array(z.uuid()).max(20).default([]),
  integrationIds: z.array(z.uuid()).max(10).default([]),
  workflows: z
    .array(z.object({ repositoryId: z.uuid(), file: z.string() }))
    .max(20)
    .default([]),
});
export type ExportPluginRequest = z.input<typeof exportPluginRequestSchema>;
