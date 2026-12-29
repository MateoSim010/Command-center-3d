import { z } from 'zod';
import { TASK_NAME_PATTERN } from './devices.js';

/**
 * Integrations (Phase 5 · M35, spec §16): connections to other applications. The first kind is
 * an MCP server reached over HTTP: the owner connects it, sees its tools and decides per tool
 * whether agents may use it, must ask first, or not at all.
 */

/** An MCP server over HTTP, or one that runs on a paired computer (M36). */
export const INTEGRATION_KINDS = ['mcp_http', 'mcp_local'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** Per tool: not offered to agents, offered but each call waits for the owner, or allowed. */
export const INTEGRATION_PERMISSIONS = ['off', 'ask', 'allow'] as const;
export type IntegrationPermission = (typeof INTEGRATION_PERMISSIONS)[number];

export const INTEGRATION_STATUSES = ['ok', 'error'] as const;

export const integrationToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  /** What the server says about the tool. A hint from the server, not a promise. */
  readOnly: z.boolean().nullable(),
  permission: z.enum(INTEGRATION_PERMISSIONS),
});
export type IntegrationTool = z.infer<typeof integrationToolSchema>;

export const integrationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(INTEGRATION_KINDS),
  /** For mcp_http. */
  url: z.string().nullable(),
  /** For mcp_local: the computer and the name of the MCP server set up there. */
  device: z.object({ id: z.uuid(), name: z.string(), online: z.boolean() }).nullable(),
  localServer: z.string().nullable(),
  /** Whether a token is stored; the token itself never leaves the server. */
  hasToken: z.boolean(),
  status: z.enum(INTEGRATION_STATUSES),
  lastError: z.string().nullable(),
  checkedAt: z.iso.datetime().nullable(),
  tools: z.array(integrationToolSchema),
  /** Agents that may use it. */
  agents: z.array(z.object({ id: z.uuid(), name: z.string() })),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Integration = z.infer<typeof integrationSchema>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Scheme, user info and host of an address (no URL class here: contracts run anywhere). */
function parts(u: string) {
  const m = /^(https?):\/\/([^/?#]*)/i.exec(u);
  const authority = m?.[2] ?? '';
  const at = authority.lastIndexOf('@');
  const hostPort = authority.slice(at + 1);
  const host = hostPort.startsWith('[')
    ? hostPort.slice(0, hostPort.indexOf(']') + 1)
    : hostPort.split(':')[0];
  return {
    scheme: m?.[1]?.toLowerCase() ?? '',
    userInfo: at >= 0,
    host: (host ?? '').toLowerCase(),
  };
}
/** https, or http on this computer only: a token never travels unencrypted. */
export const integrationUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .refine((u) => {
    const p = parts(u);
    return p.scheme === 'https' || LOCAL_HOSTS.has(p.host);
  }, 'Use an https address (http only for this computer)')
  .refine((u) => !parts(u).userInfo, 'Put a token in the token field, not in the address');

const integrationName = z.string().trim().min(1).max(40);
const integrationToken = z.string().trim().min(1).max(4000);

export const createIntegrationRequestSchema = z.union([
  z.object({
    name: integrationName,
    url: integrationUrlSchema,
    /** Sent as "Authorization: Bearer …". */
    token: integrationToken.optional(),
  }),
  z.object({
    name: integrationName,
    /** A paired computer, and an MCP server set up there with `acc-agent mcp add`. */
    deviceId: z.uuid(),
    localServer: z.string().regex(TASK_NAME_PATTERN),
  }),
]);
export type CreateIntegrationRequest = z.infer<typeof createIntegrationRequestSchema>;

/** Only the fields sent change. A token of null removes the stored token. */
export const updateIntegrationRequestSchema = z
  .object({
    name: integrationName,
    url: integrationUrlSchema,
    token: integrationToken.nullable(),
    permissions: z.record(z.string().max(200), z.enum(INTEGRATION_PERMISSIONS)),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateIntegrationRequest = z.infer<typeof updateIntegrationRequestSchema>;

/** A call an agent wants to make with an "ask" tool, waiting for the owner. */
export const integrationCallSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  integration: z.string(),
  tool: z.string(),
  input: z.unknown(),
  createdAt: z.iso.datetime(),
});
export type IntegrationCall = z.infer<typeof integrationCallSchema>;

export const decideIntegrationCallRequestSchema = z.object({ allow: z.boolean() });

export const integrationResponseSchema = z.object({ integration: integrationSchema });
export const listIntegrationsResponseSchema = z.object({
  integrations: z.array(integrationSchema),
});
export const listIntegrationCallsResponseSchema = z.object({
  calls: z.array(integrationCallSchema),
});

/**
 * The applications spec §16 names, and what the Command Center does with each today. Only what
 * was built and tested is called supported (spec §16: never claim an integration before it is
 * validated). Everything else can be tried through an MCP server the app or its maker offers.
 */
export const CATALOG_STATUSES = ['built_in', 'partial', 'not_yet'] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

export interface CatalogEntry {
  name: string;
  status: CatalogStatus;
  /** What exists, for built-in and partial entries (English; the page translates by key). */
  how?:
    | 'git'
    | 'checks'
    | 'obsidian'
    | 'web'
    | 'desktop'
    | 'folders'
    | 'claude_code'
    | 'search_service';
}

export const INTEGRATION_CATALOG: { group: string; apps: CatalogEntry[] }[] = [
  {
    group: 'development',
    apps: [
      { name: 'GitHub', status: 'partial', how: 'git' },
      { name: 'GitLab', status: 'partial', how: 'git' },
      { name: 'VS Code', status: 'not_yet' },
      { name: 'Cursor', status: 'not_yet' },
      { name: 'JetBrains', status: 'not_yet' },
      { name: 'Docker', status: 'not_yet' },
      { name: 'Terminals', status: 'partial', how: 'checks' },
      { name: 'Databases', status: 'not_yet' },
      { name: 'CI/CD', status: 'not_yet' },
      { name: 'Claude Code', status: 'built_in', how: 'claude_code' },
    ],
  },
  {
    group: 'cad',
    apps: [
      'Rhino',
      'Grasshopper',
      'Revit',
      'AutoCAD',
      'Archicad',
      'SketchUp',
      'Blender',
      'FreeCAD',
    ].map((name) => ({ name, status: 'not_yet' as const })),
  },
  {
    group: 'creative',
    apps: [
      'Twinmotion',
      'Enscape',
      'V-Ray',
      'D5 Render',
      'Photoshop',
      'Illustrator',
      'InDesign',
      'Premiere Pro',
      'After Effects',
    ].map((name) => ({ name, status: 'not_yet' as const })),
  },
  {
    group: 'productivity',
    apps: [
      'Gmail',
      'Outlook Mail',
      'Google Calendar',
      'Outlook Calendar',
      'Teams',
      'Discord',
      'Slack',
      'Word',
      'Excel',
      'PowerPoint',
      'Google Docs and Sheets',
    ].map((name) => ({ name, status: 'not_yet' as const })),
  },
  {
    group: 'knowledge',
    apps: [
      { name: 'Obsidian', status: 'built_in', how: 'obsidian' },
      { name: 'Figma', status: 'not_yet' },
      { name: 'Canva', status: 'not_yet' },
      { name: 'Notion', status: 'not_yet' },
      { name: 'Miro', status: 'not_yet' },
    ],
  },
  {
    group: 'research',
    apps: [
      { name: 'Browser', status: 'partial', how: 'web' },
      { name: 'Search engines', status: 'built_in', how: 'search_service' },
      { name: 'Google Drive', status: 'partial', how: 'folders' },
      { name: 'OneDrive', status: 'partial', how: 'folders' },
      { name: 'Dropbox', status: 'partial', how: 'folders' },
      { name: 'SharePoint', status: 'not_yet' },
      { name: 'Zotero', status: 'not_yet' },
      { name: 'Power BI', status: 'not_yet' },
    ],
  },
  {
    group: 'any_app',
    apps: [{ name: 'Any desktop app', status: 'partial', how: 'desktop' }],
  },
];
