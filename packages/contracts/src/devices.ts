import { z } from 'zod';

/**
 * Local agent (Local Execution Service, spec §10.2): a small program on the user's own computer
 * that connects out to the server and gives path-scoped access to folders the user allowed in
 * the agent's own config file. The server can ask; only the agent decides what is reachable.
 */

export const AGENT_PLATFORMS = ['win32', 'darwin', 'linux', 'other'] as const;
export const agentPlatformSchema = z.enum(AGENT_PLATFORMS);

/** A folder the agent allows, named in its config. Requests address files as (root, path). */
export const agentRootSchema = z.object({
  name: z.string().min(1).max(64),
  /** Absolute path on the agent's machine; shown to the owner, never used by the server. */
  path: z.string().min(1).max(1024),
  /**
   * Git writes (commit, switch branch, pull, push) are allowed in this folder. Off unless the
   * owner turns it on in the agent's config; each write still needs approval in the app.
   */
  gitWrite: z.boolean().optional(),
  /**
   * Workflows (scripts in its `workflows/` folder) may run here (Phase 4 · M16). Off unless the
   * owner turns it on; each new version of a workflow still needs approval in the app.
   */
  workflows: z.boolean().optional(),
  /**
   * New notes may be created in this folder (M27: saving research to an Obsidian vault). Off
   * unless the owner turns it on; the agent only creates new Markdown files, never changes or
   * deletes one, and each note is saved by the owner in the app.
   */
  notesWrite: z.boolean().optional(),
});
export type AgentRoot = z.infer<typeof agentRootSchema>;

export const TASK_NAME_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,47}$/;

/**
 * A command the owner allowed in the agent's config, e.g. "test" → `pnpm test` in a repository.
 * The server can only ask to run a task by name: it never sends a command line.
 */
export const agentTaskSchema = z.object({
  name: z.string().regex(TASK_NAME_PATTERN),
  /** Allowed folder it runs in, and a sub-folder of it ("" for the folder itself). */
  root: z.string().min(1).max(64),
  cwd: z.string().max(1024).default(''),
  command: z.string().min(1).max(1024),
  args: z.array(z.string().max(1024)).max(50).default([]),
  /** Stopped after this many seconds. */
  timeoutSec: z.number().int().min(1).max(3600).default(600),
});
export type AgentTask = z.infer<typeof agentTaskSchema>;

/**
 * An MCP server that runs on the computer (M36), started by the agent. Like tasks, these are
 * set up on that computer only (`acc-agent mcp add`); the server can list and use them but never
 * add or change one, so it cannot make the computer run a command. Environment variables stay
 * in the agent's config and are never reported.
 */
export const agentMcpServerSchema = z.object({
  name: z.string().regex(TASK_NAME_PATTERN),
  command: z.string().min(1).max(1024),
  args: z.array(z.string().max(1024)).max(50).default([]),
});
export type AgentMcpServer = z.infer<typeof agentMcpServerSchema>;

/** Lists the tools of one of the computer's MCP servers (M36). */
export const mcpToolsParamsSchema = z.object({ server: z.string().regex(TASK_NAME_PATTERN) });
/** Calls one tool of one of the computer's MCP servers (M36). */
export const mcpCallParamsSchema = mcpToolsParamsSchema.extend({
  tool: z.string().min(1).max(200),
  input: z.record(z.string(), z.unknown()).default({}),
});
export const mcpToolInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  readOnly: z.boolean().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
});
export const mcpToolsResultSchema = z.object({ tools: z.array(mcpToolInfoSchema) });
export const mcpCallResultSchema = z.object({ text: z.string(), isError: z.boolean() });

// ── REST ────────────────────────────────────────────────────────────────────────────────────────

/** XXXX-XXXX, from an alphabet without look-alike characters. */
export const PAIRING_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export const pairingCodeResponseSchema = z.object({
  code: z.string().regex(PAIRING_CODE_PATTERN),
  expiresAt: z.iso.datetime(),
});
export type PairingCodeResponse = z.infer<typeof pairingCodeResponseSchema>;

/** What a paired device is: a local agent (files, Git, tasks) or a voice satellite (TDR 0030). */
export const DEVICE_KINDS = ['agent', 'voice'] as const;
export const deviceKindSchema = z.enum(DEVICE_KINDS);
export type DeviceKind = z.infer<typeof deviceKindSchema>;

export const pairDeviceRequestSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .transform((c) => (c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c))
    .pipe(z.string().regex(PAIRING_CODE_PATTERN, 'Invalid pairing code')),
  name: z.string().trim().min(1).max(64),
  platform: agentPlatformSchema,
  /** Older agents send no kind. */
  kind: deviceKindSchema.default('agent'),
});
export type PairDeviceRequest = z.input<typeof pairDeviceRequestSchema>;

export const pairDeviceResponseSchema = z.object({
  device: z.object({ id: z.uuid(), name: z.string() }),
  /** Shown once to the agent, which stores it in its config. Only a hash is kept on the server. */
  token: z.string().min(32),
});
export type PairDeviceResponse = z.infer<typeof pairDeviceResponseSchema>;

export const deviceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: deviceKindSchema,
  platform: agentPlatformSchema,
  /** Voice satellites: the conversation their spoken requests go to (null until the first). */
  voiceConversationId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
  online: z.boolean(),
  /** Reported by the agent while connected. */
  agentVersion: z.string().nullable(),
  roots: z.array(agentRootSchema),
  /** Tasks the agent allows, as reported while connected. */
  tasks: z.array(agentTaskSchema),
  /** Desktop control is turned on on this computer (M26), as reported while connected. */
  desktop: z.boolean(),
  /** Quick actions (open an app, folder or website; volume) are on (M51), while connected. */
  pc: z.boolean(),
  /** MCP servers set up on this computer (M36), as reported while connected. */
  mcp: z.array(agentMcpServerSchema),
});
export type Device = z.infer<typeof deviceSchema>;

export const listDevicesResponseSchema = z.object({ devices: z.array(deviceSchema) });

export const fileQuerySchema = z.object({
  root: z.string().min(1).max(64),
  /** Relative to the root, "/"-separated; "" is the root itself. */
  path: z.string().max(1024).default(''),
});
export type FileQuery = z.input<typeof fileQuerySchema>;

/** A Markdown note's file name: no folders, no hidden files, ends in .md. */
// eslint-disable-next-line no-control-regex -- control characters are refused in file names
export const NOTE_FILE_PATTERN = /^[^\\/:*?"<>|\x00-\x1f.][^\\/:*?"<>|\x00-\x1f]{0,150}\.md$/;

/**
 * Creates a new note (M27): in `folder` (made if missing) inside `path` of the allowed folder.
 * An existing note is never replaced: the agent picks "name 2.md", "name 3.md" and so on.
 */
export const notesCreateParamsSchema = fileQuerySchema.extend({
  folder: z
    .string()
    // eslint-disable-next-line no-control-regex -- control characters are refused in file names
    .regex(/^[^\\/:*?"<>|\x00-\x1f.][^\\/:*?"<>|\x00-\x1f]{0,60}$/)
    .optional(),
  file: z.string().regex(NOTE_FILE_PATTERN),
  content: z.string().max(1024 * 1024),
});
export type NotesCreateParams = z.input<typeof notesCreateParamsSchema>;
export const notesCreateResultSchema = z.object({
  /** Where the note was created, relative to the allowed folder. */
  path: z.string(),
});

export const fileEntrySchema = z.object({
  name: z.string(),
  kind: z.enum(['file', 'directory']),
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

export const listFilesResultSchema = z.object({
  path: z.string(),
  entries: z.array(fileEntrySchema),
});
export type ListFilesResult = z.infer<typeof listFilesResultSchema>;

export const readFileResultSchema = z.object({
  path: z.string(),
  content: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
});
export type ReadFileResult = z.infer<typeof readFileResultSchema>;

/**
 * Non-text files (M44) come in chunks: an agent message stays well under the server's 4 MB
 * frame limit once base64-encoded. A file over MAX_BINARY_BYTES is not sent.
 */
export const FILE_CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_BINARY_BYTES = 32 * 1024 * 1024;
export const fileChunkQuerySchema = fileQuerySchema.extend({
  offset: z.number().int().nonnegative(),
  length: z.number().int().min(1).max(FILE_CHUNK_BYTES),
});
export const fileChunkResultSchema = z.object({
  path: z.string(),
  size: z.number().int().nonnegative().max(MAX_BINARY_BYTES),
  modifiedAt: z.iso.datetime(),
  offset: z.number().int().nonnegative(),
  /** base64 */
  data: z.string(),
});
export type FileChunkResult = z.infer<typeof fileChunkResultSchema>;

/** Recursive listing of files under a folder, for indexing (e.g. every note in a vault). */
export const walkQuerySchema = z.object({
  root: z.string().min(1).max(64),
  path: z.string().max(1024).default(''),
  /** Only files with these extensions (lower case, with the dot), e.g. [".md"]. */
  extensions: z
    .array(z.string().regex(/^\.[a-z0-9]{1,10}$/))
    .max(20)
    .optional(),
  /** Extra names to skip, same pattern format as the agent's exclusions (e.g. ".obsidian"). */
  ignore: z.array(z.string().min(1).max(64)).max(50).default([]),
  maxFiles: z.number().int().min(1).max(20_000).default(5000),
});
export type WalkQuery = z.input<typeof walkQuerySchema>;

export const walkResultSchema = z.object({
  files: z.array(
    z.object({
      /** Relative to the root, "/"-separated. */
      path: z.string(),
      size: z.number().int().nonnegative(),
      modifiedAt: z.iso.datetime(),
    }),
  ),
  /** True when maxFiles was reached and some files were left out. */
  truncated: z.boolean(),
});
export type WalkResult = z.infer<typeof walkResultSchema>;

// ── Agent protocol (WebSocket, JSON text frames) ─────────────────────────────────────────────

export const AGENT_PROTOCOL_VERSION = 1;

/** First frame from the agent. The server closes the socket if it is late or the token is bad. */
export const agentHelloSchema = z.object({
  type: z.literal('hello'),
  protocol: z.literal(AGENT_PROTOCOL_VERSION),
  token: z.string().min(32).max(256),
  agentVersion: z.string().max(32),
  platform: agentPlatformSchema,
  roots: z.array(agentRootSchema).max(50),
  /** Older agents (M6–M8) send no tasks. */
  tasks: z.array(agentTaskSchema).max(100).default([]),
  /** Desktop control is turned on in the agent's config (M26); older agents send nothing. */
  desktop: z.boolean().default(false),
  /** Quick actions on this computer (M51); older agents cannot do them. */
  pc: z.boolean().default(false),
  /** MCP servers set up on this computer (M36); older agents send nothing. */
  mcp: z.array(agentMcpServerSchema).max(20).default([]),
  /** Can send files in chunks, for 3D models and other non-text files (M44). */
  binaryFiles: z.boolean().default(false),
});
export type AgentHello = z.infer<typeof agentHelloSchema>;

/** The server's answer to a valid hello. Until it arrives the agent is not online. */
export const agentWelcomeSchema = z.object({
  type: z.literal('welcome'),
  deviceId: z.uuid(),
  deviceName: z.string(),
});
export type AgentWelcome = z.infer<typeof agentWelcomeSchema>;

export const AGENT_METHODS = [
  'fs.list',
  'fs.read',
  'fs.walk',
  'fs.chunk',
  'git.status',
  'git.log',
  'git.show',
  'git.diff',
  'git.commit',
  'git.switch',
  'git.pull',
  'git.push',
  'task.run',
  'task.cancel',
  'workspace.create',
  'workspace.list',
  'workspace.read',
  'workspace.write',
  'workspace.edit',
  'workspace.delete',
  'workspace.diff',
  'workspace.task',
  'workspace.merge',
  'workspace.remove',
  'workflow.list',
  'workflow.read',
  'workflow.run',
  'workflow.write',
  'notes.create',
  'desktop.status',
  'desktop.screenshot',
  'desktop.act',
  'pc.act',
  'mcp.tools',
  'mcp.call',
] as const;
export type AgentMethod = (typeof AGENT_METHODS)[number];

export const agentRequestSchema = z.object({
  type: z.literal('request'),
  id: z.string().min(1).max(64),
  method: z.enum(AGENT_METHODS),
  params: z.unknown(),
});
export type AgentRequest = z.infer<typeof agentRequestSchema>;

/** Errors the agent reports; the server turns them into HTTP errors. */
export const AGENT_ERROR_CODES = [
  'unknown_root',
  'outside_root',
  'excluded',
  'not_found',
  'not_a_directory',
  'not_a_file',
  'too_large',
  'binary_file',
  'bad_request',
  'not_a_repository',
  /** Git writes are off for this folder in the agent's config. */
  'not_allowed',
  /** The repository changed since the operation was reviewed. */
  'stale',
  'git_failed',
  'unknown_task',
  'busy',
  /** A merge could not be applied cleanly; nothing was changed. */
  'conflict',
  /** Desktop control is off in the agent's config on that computer (M26). */
  'desktop_off',
  /** The computer is locked or no one is signed in: desktop control waits (spec §10.6). */
  'session_locked',
  /** Quick actions are off in the agent's config on that computer (M51). */
  'pc_off',
  /** This computer cannot do it (no desktop driver for its platform). */
  'unsupported',
  /** No MCP server with that name is set up on this computer (M36). */
  'unknown_server',
  /** The computer's MCP server did not start or answer (M36). */
  'server_failed',
  'internal',
] as const;
export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

export const agentResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    type: z.literal('response'),
    id: z.string(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    type: z.literal('response'),
    id: z.string(),
    ok: z.literal(false),
    error: z.object({ code: z.enum(AGENT_ERROR_CODES), message: z.string().max(500) }),
  }),
]);
export type AgentResponse = z.infer<typeof agentResponseSchema>;

/** Close codes the server uses, so the agent knows whether reconnecting can help. */
export const AGENT_CLOSE = {
  /** Token unknown or device removed: pair again. */
  unauthorized: 4401,
  /** Another connection for the same device took over. */
  replaced: 4409,
  /** No hello in time, or a malformed frame. */
  protocolError: 4400,
} as const;
