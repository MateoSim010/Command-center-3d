import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type AgentTask,
  agentMcpServerSchema,
  agentRootSchema,
  agentTaskSchema,
  TASK_NAME_PATTERN,
} from '@acc/contracts';
import { z } from 'zod';

/**
 * The agent's config file. It is the only place allowed folders are defined: the server can
 * see them but cannot change them. It also holds the device token, so it is written readable
 * by the current user only.
 */
/** An MCP server on this computer (M36), with what stays here: its environment and folder. */
const localMcpServerSchema = agentMcpServerSchema.extend({
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().min(1).optional(),
});

export const agentConfigSchema = z.object({
  serverUrl: z.url().optional(),
  deviceId: z.uuid().optional(),
  deviceName: z.string().optional(),
  token: z.string().optional(),
  roots: z.array(agentRootSchema).default([]),
  /** Extra names never to list or read, on top of DEFAULT_EXCLUDES. */
  exclude: z.array(z.string().min(1)).default([]),
  /** Commands the app may ask to run, by name, after the owner approves each run. */
  tasks: z.array(agentTaskSchema).default([]),
  /** Where agent-run worktrees go (default: "worktrees" next to this file). */
  workspacesDir: z.string().min(1).optional(),
  /**
   * Desktop control (M26): agent runs may look at this computer's screen and use its mouse and
   * keyboard, each run started and watched by the owner in the app. Off unless turned on here.
   */
  desktop: z.boolean().default(false),
  /**
   * Quick actions (M51): open an app, folder, website or window, and set the volume, when the
   * owner asks in a chat or by voice. On unless turned off here.
   */
  pc: z.boolean().default(true),
  /**
   * MCP servers on this computer (M36) the app may use, each started by the agent on first use.
   * Environment variables (for example a server's own API key) stay here, never sent to the app.
   */
  mcp: z.array(localMcpServerSchema).default([]),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;

export const ROOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

export function defaultConfigPath(): string {
  return process.env.ACC_AGENT_CONFIG ?? path.join(os.homedir(), '.acc-agent', 'config.json');
}

/**
 * Agent-run worktrees live next to the config, in the agent's own data folder: never inside an
 * allowed folder, so the owner's working copy is not touched until they approve a merge.
 */
export function defaultWorkspacesDir(): string {
  return (
    process.env.ACC_AGENT_WORKTREES ?? path.join(path.dirname(defaultConfigPath()), 'worktrees')
  );
}

export async function loadConfig(file: string): Promise<AgentConfig> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return agentConfigSchema.parse({});
    throw err;
  }
  return agentConfigSchema.parse(JSON.parse(raw));
}

export async function saveConfig(file: string, config: AgentConfig): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Write then rename, so a crash never leaves half a config (and a lost token) behind.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
  // On Windows chmod only toggles read-only; the file stays in the user's profile folder.
  if (process.platform !== 'win32') await chmod(file, 0o600);
}

export async function addRoot(
  config: AgentConfig,
  name: string,
  folder: string,
): Promise<AgentConfig> {
  if (!ROOT_NAME_PATTERN.test(name)) {
    throw new Error('Use letters, digits, spaces, "_", "." or "-" for the name (max 64)');
  }
  if (config.roots.some((r) => r.name === name)) {
    throw new Error(`There is already an allowed folder named "${name}"`);
  }
  const absolute = path.resolve(folder);
  const s = await stat(absolute).catch(() => null);
  if (!s?.isDirectory()) throw new Error(`Not a folder: ${absolute}`);
  return { ...config, roots: [...config.roots, { name, path: absolute }] };
}

export function removeRoot(config: AgentConfig, name: string): AgentConfig {
  if (!config.roots.some((r) => r.name === name)) {
    throw new Error(`No allowed folder named "${name}"`);
  }
  return {
    ...config,
    roots: config.roots.filter((r) => r.name !== name),
    // A task cannot outlive its folder.
    tasks: config.tasks.filter((t) => t.root !== name),
  };
}

/** Turns Git writes (commit, branch, pull, push — each still approved in the app) on or off. */
export function setGitWrite(config: AgentConfig, name: string, on: boolean): AgentConfig {
  if (!config.roots.some((r) => r.name === name)) {
    throw new Error(`No allowed folder named "${name}"`);
  }
  return {
    ...config,
    roots: config.roots.map((r) => {
      if (r.name !== name) return r;
      const rest = { ...r };
      delete rest.gitWrite;
      return on ? { ...rest, gitWrite: true } : rest;
    }),
  };
}

/** Turns workflows (scripts in the folder's `workflows/`, each version approved) on or off. */
export function setWorkflows(config: AgentConfig, name: string, on: boolean): AgentConfig {
  if (!config.roots.some((r) => r.name === name)) {
    throw new Error(`No allowed folder named "${name}"`);
  }
  return {
    ...config,
    roots: config.roots.map((r) => {
      if (r.name !== name) return r;
      const rest = { ...r };
      delete rest.workflows;
      return on ? { ...rest, workflows: true } : rest;
    }),
  };
}

/** Turns saving new notes (research saved to the vault, M27) on or off. */
export function setNotesWrite(config: AgentConfig, name: string, on: boolean): AgentConfig {
  if (!config.roots.some((r) => r.name === name)) {
    throw new Error(`No allowed folder named "${name}"`);
  }
  return {
    ...config,
    roots: config.roots.map((r) => {
      if (r.name !== name) return r;
      const rest = { ...r };
      delete rest.notesWrite;
      return on ? { ...rest, notesWrite: true } : rest;
    }),
  };
}

/** Turns quick actions (M51) on or off for this computer. */
export function setPc(config: AgentConfig, on: boolean): AgentConfig {
  return { ...config, pc: on };
}

/** Turns desktop control on or off for this computer. */
export function setDesktop(config: AgentConfig, on: boolean): AgentConfig {
  return { ...config, desktop: on };
}

export function addTask(
  config: AgentConfig,
  task: Omit<AgentTask, 'cwd' | 'args' | 'timeoutSec'> & Partial<AgentTask>,
): AgentConfig {
  if (!TASK_NAME_PATTERN.test(task.name)) {
    throw new Error('Use lower-case letters, digits, "_", "." or "-" for the task name (max 48)');
  }
  if (config.tasks.some((t) => t.name === task.name)) {
    throw new Error(`There is already a task named "${task.name}"`);
  }
  if (!config.roots.some((r) => r.name === task.root)) {
    throw new Error(`No allowed folder named "${task.root}"`);
  }
  if (/\.(cmd|bat)$/i.test(task.command)) {
    throw new Error('Tasks run without a shell, so .cmd and .bat files cannot be used');
  }
  const parsed = agentTaskSchema.parse(task);
  if (parsed.cwd.split(/[\\/]+/).includes('..') || path.isAbsolute(parsed.cwd)) {
    throw new Error('--cwd must be a folder inside the allowed folder');
  }
  return { ...config, tasks: [...config.tasks, parsed] };
}

export function removeTask(config: AgentConfig, name: string): AgentConfig {
  if (!config.tasks.some((t) => t.name === name)) throw new Error(`No task named "${name}"`);
  return { ...config, tasks: config.tasks.filter((t) => t.name !== name) };
}

export function addMcpServer(
  config: AgentConfig,
  server: {
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    cwd?: string;
  },
): AgentConfig {
  if (!TASK_NAME_PATTERN.test(server.name)) {
    throw new Error('Use lower-case letters, digits, "_", "." or "-" for the name (max 48)');
  }
  if (config.mcp.some((s) => s.name === server.name)) {
    throw new Error(`There is already an MCP server named "${server.name}"`);
  }
  if (server.cwd !== undefined && !path.isAbsolute(server.cwd)) {
    throw new Error('--cwd must be a full path');
  }
  const parsed = localMcpServerSchema.parse(server);
  return { ...config, mcp: [...config.mcp, parsed] };
}

export function removeMcpServer(config: AgentConfig, name: string): AgentConfig {
  if (!config.mcp.some((s) => s.name === name)) throw new Error(`No MCP server named "${name}"`);
  return { ...config, mcp: config.mcp.filter((s) => s.name !== name) };
}
