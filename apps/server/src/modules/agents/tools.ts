import { type MemoryService, proposeMemorySchema } from '../memory/service.js';
import type { AgentToolSpec } from '@acc/ai';
import {
  type AgentTool,
  createDecisionRequestSchema,
  DECISION_STATUSES,
  MARKETING_CHANNELS,
  keyComboSchema,
  type Resource,
  researchReportSchema,
  SNIPPET_MARK,
} from '@acc/contracts';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { DecisionService } from '../decisions/service.js';
import type { DesktopResult, DesktopService } from '../desktop/service.js';
import type { DevicesService } from '../devices/service.js';
import type { GitService } from '../git/service.js';
import type { KnowledgeService } from '../knowledge/service.js';
import type { ResearchService } from '../research/service.js';
import { summarizeTable } from './table.js';
import type { WorkspaceRef, Workspaces } from './workspace.js';

/** What a tool may return to the model, at most. Longer output is cut with a note. */
export const MAX_TOOL_OUTPUT = 20_000;

export interface ToolContext {
  ownerId: string;
  projectId: string;
  /** The run, for tools that keep a record of it (research sources, M27). */
  runId: string;
  /** The run's worktree, for agents that change files (M13). */
  workspace?: WorkspaceRef;
  /** Counts check runs, so each gets its own id on the computer. */
  checks?: { n: number };
}

export interface ToolDeps {
  knowledge: Pick<KnowledgeService, 'list' | 'search' | 'document'>;
  devices: Pick<DevicesService, 'listFiles' | 'readFile'>;
  git: Pick<GitService, 'status' | 'log' | 'diff'>;
  workspaces: Workspaces;
  research: ResearchService['tools'];
  desktop: DesktopService['tools'];
  decisions: DecisionService['tools'];
  /** The owner's work across projects, for the Personal assistant (M55). */
  work?: {
    tasks(ownerId: string, open: boolean): Promise<string>;
    overview(ownerId: string, projectId: string | null): Promise<string>;
  };
  /** The content calendar and the product's numbers, for the Marketing agent (M55). */
  marketing?: {
    calendar(ownerId: string): Promise<string>;
    draft(ownerId: string, runId: string, input: MarketingDraft): Promise<string>;
    numbers(ownerId: string): Promise<string>;
  };
  /** Proposals for the owner's memory (M57). */
  memory?: Pick<MemoryService['tools'], 'propose'>;
}

export const marketingDraftSchema = z.object({
  title: z.string().trim().min(1).max(200),
  channel: z.enum(MARKETING_CHANNELS),
  body: z.string().trim().min(1).max(20_000).describe('The text of the post, ready to read'),
  planned_for: z.iso
    .date()
    .optional()
    .describe('The day it is meant to go out, YYYY-MM-DD; the owner still decides'),
  notes: z.string().trim().max(1000).optional().describe('Why this post, for the owner'),
});
export type MarketingDraft = z.infer<typeof marketingDraftSchema>;

function needs<T>(dep: T | undefined): T {
  if (!dep) throw new AppError(400, 'unavailable', 'This tool is not available here.');
  return dep;
}

interface ToolDef<T> {
  description: string;
  input: z.ZodType<T>;
  /** Text, or text with a picture (desktop screenshots, M26). */
  run(ctx: ToolContext, input: T, deps: ToolDeps): Promise<string | DesktopResult>;
}

const resourceId = z.uuid().describe('Folder id from list_project_folders');
/** A path inside the folder, "/"-separated; ".." and absolute paths are refused. */
const relativePath = z
  .string()
  .max(1000)
  .describe('Path inside the folder, "/"-separated, e.g. "notes/plan.md"')
  .refine(
    (p) => !p.startsWith('/') && !/^[a-zA-Z]:/.test(p) && !p.split(/[\\/]/).includes('..'),
    'Use a path inside the folder (no "..", not absolute)',
  );

/** A folder of the run's project, or a clear error the model can correct. */
async function folder(ctx: ToolContext, deps: ToolDeps, id: string): Promise<Resource> {
  const found = (await deps.knowledge.list(ctx.ownerId, ctx.projectId)).find((r) => r.id === id);
  if (!found) throw new AppError(404, 'not_found', 'No folder with this id in the project');
  return found;
}
const inside = (r: Resource, rel: string) =>
  [r.path, rel.replace(/\\/g, '/')].filter(Boolean).join('/').replace(/\/+$/, '');

const define = <T>(d: ToolDef<T>) => d as ToolDef<unknown>;

/** Desktop tools: a point on the latest screenshot, and why (shown to the owner). */
const screenX = z
  .number()
  .int()
  .min(0)
  .max(10_000)
  .describe('Pixels from the left of the screenshot');
const screenY = z
  .number()
  .int()
  .min(0)
  .max(10_000)
  .describe('Pixels from the top of the screenshot');
const purpose = z
  .string()
  .trim()
  .max(200)
  .optional()
  .describe('What this step is for, in a few words; shown to the owner, who may have to allow it');

/** The run's worktree, or an error the model can read when this run has none. */
function workspaceOf(ctx: ToolContext): WorkspaceRef {
  if (!ctx.workspace) {
    throw new AppError(400, 'no_workspace', 'This run has no repository to change.');
  }
  return ctx.workspace;
}
/** True when the folder is the repository this run works on: reads then see the run's edits. */
const isWorkspaceRepo = (ctx: ToolContext, id: string) => ctx.workspace?.resourceId === id;
const filePath = relativePath.refine((p) => p.trim().length > 0, 'A file path is required');

/** The tool catalogue (M12: read-only). Agents get the subset their definition lists. */
export const TOOLS: Record<AgentTool, ToolDef<unknown>> = {
  list_project_folders: define({
    description:
      'List the folders linked to this project (notes, plain folders, Git repositories), with their ids. Start here.',
    input: z.object({}),
    async run(ctx, _input, deps) {
      const folders = await deps.knowledge.list(ctx.ownerId, ctx.projectId);
      if (folders.length === 0) return 'This project has no linked folders.';
      return folders
        .map(
          (f) =>
            `${f.id} · ${f.kind} · "${f.label}" on ${f.deviceName}` +
            (f.kind === 'repository' ? '' : ` · ${f.documentCount} notes indexed`),
        )
        .join('\n');
    },
  }),

  search_notes: define({
    description:
      "Search the project's indexed notes by words (and by meaning when enabled). Returns titles, paths and short snippets.",
    input: z.object({
      query: z.string().min(1).max(500),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    async run(ctx, input, deps) {
      const hits = await deps.knowledge.search(ctx.ownerId, {
        q: input.query,
        projectId: ctx.projectId,
        limit: input.limit ?? 8,
      });
      if (hits.length === 0) return 'No matching notes.';
      const plain = (s: string) =>
        s.split(SNIPPET_MARK.start).join('').split(SNIPPET_MARK.end).join('');
      return hits
        .map((h) => `${h.resourceId} · ${h.path} · "${h.title}"\n  ${plain(h.snippet)}`)
        .join('\n');
    },
  }),

  read_note: define({
    description: 'Read an indexed note in full (from the last sync), with its links and backlinks.',
    input: z.object({ resource_id: resourceId, path: relativePath }),
    async run(ctx, input, deps) {
      await folder(ctx, deps, input.resource_id);
      const doc = await deps.knowledge.document(ctx.ownerId, input.resource_id, {
        path: input.path,
      });
      const links = doc.links.map((l) => l.path ?? `${l.target} (missing)`).join(', ');
      const backlinks = doc.backlinks.map((b) => b.path).join(', ');
      return [
        `# ${doc.title} (${doc.path}, changed ${doc.modifiedAt})`,
        links && `Links: ${links}`,
        backlinks && `Backlinks: ${backlinks}`,
        '',
        doc.content,
      ]
        .filter((l) => l !== '')
        .join('\n');
    },
  }),

  list_files: define({
    description:
      'List files and subfolders in a project folder on the computer. For the repository you are changing, this shows your worktree, with your edits.',
    input: z.object({ resource_id: resourceId, path: relativePath.optional() }),
    async run(ctx, input, deps) {
      if (isWorkspaceRepo(ctx, input.resource_id)) {
        const list = await deps.workspaces.list(workspaceOf(ctx), input.path ?? '');
        if (list.entries.length === 0) return 'Empty folder.';
        return list.entries.map((e) => (e.kind === 'directory' ? `${e.name}/` : e.name)).join('\n');
      }
      const r = await folder(ctx, deps, input.resource_id);
      const list = await deps.devices.listFiles(ctx.ownerId, r.deviceId, {
        root: r.root,
        path: inside(r, input.path ?? ''),
      });
      if (list.entries.length === 0) return 'Empty folder.';
      return list.entries
        .map((e) => `${e.kind === 'directory' ? `${e.name}/` : e.name}`)
        .join('\n');
    },
  }),

  read_file: define({
    description:
      'Read a text file from a project folder on the computer. For the repository you are changing, this reads your worktree, with your edits.',
    input: z.object({ resource_id: resourceId, path: relativePath }),
    async run(ctx, input, deps) {
      if (isWorkspaceRepo(ctx, input.resource_id)) {
        return (await deps.workspaces.read(workspaceOf(ctx), input.path)).content;
      }
      const r = await folder(ctx, deps, input.resource_id);
      const file = await deps.devices.readFile(ctx.ownerId, r.deviceId, {
        root: r.root,
        path: inside(r, input.path),
      });
      return file.content;
    },
  }),

  git_status: define({
    description: 'Current branch, ahead/behind and changed files of a Git repository folder.',
    input: z.object({ resource_id: resourceId }),
    async run(ctx, input, deps) {
      await folder(ctx, deps, input.resource_id);
      return JSON.stringify(await deps.git.status(ctx.ownerId, input.resource_id), null, 1);
    },
  }),

  git_log: define({
    description: 'Recent commits of a Git repository folder.',
    input: z.object({ resource_id: resourceId, limit: z.number().int().min(1).max(30).optional() }),
    async run(ctx, input, deps) {
      await folder(ctx, deps, input.resource_id);
      const log = await deps.git.log(ctx.ownerId, input.resource_id, {
        limit: input.limit ?? 15,
      });
      return JSON.stringify(log, null, 1);
    },
  }),

  git_diff: define({
    description:
      'Diff of one file in a Git repository folder: its uncommitted changes, or its change in a given commit.',
    input: z.object({
      resource_id: resourceId,
      file: relativePath,
      commit: z
        .string()
        .regex(/^[0-9a-f]{7,40}$/)
        .optional(),
    }),
    async run(ctx, input, deps) {
      await folder(ctx, deps, input.resource_id);
      const diff = await deps.git.diff(ctx.ownerId, input.resource_id, {
        file: input.file,
        ...(input.commit && { commit: input.commit }),
      });
      return JSON.stringify(diff, null, 1);
    },
  }),

  // ── Changes (M13): only in the run's own worktree, merged only after the owner approves ──
  write_file: define({
    description:
      'Create or overwrite a text file in your worktree of the repository (the whole content). Prefer edit_file for small changes to existing files.',
    input: z.object({ path: filePath, content: z.string().max(1024 * 1024) }),
    async run(ctx, input, deps) {
      const r = await deps.workspaces.write(workspaceOf(ctx), input.path, input.content);
      return `Wrote ${r.file} (${r.bytes} bytes).`;
    },
  }),

  edit_file: define({
    description:
      'Replace one exact piece of text in a file in your worktree. old_text must occur exactly once in the file: include enough surrounding lines to make it unique.',
    input: z.object({
      path: filePath,
      old_text: z
        .string()
        .min(1)
        .max(1024 * 1024),
      new_text: z.string().max(1024 * 1024),
    }),
    async run(ctx, input, deps) {
      const r = await deps.workspaces.edit(
        workspaceOf(ctx),
        input.path,
        input.old_text,
        input.new_text,
      );
      return `Edited ${r.file}.`;
    },
  }),

  delete_file: define({
    description: 'Delete a file in your worktree.',
    input: z.object({ path: filePath }),
    async run(ctx, input, deps) {
      const r = await deps.workspaces.remove(workspaceOf(ctx), input.path);
      return `Deleted ${r.file}.`;
    },
  }),

  view_changes: define({
    description:
      'Show everything you changed so far in your worktree: the changed files and the diff. This is what the owner will review.',
    input: z.object({}),
    async run(ctx, _input, deps) {
      const changes = await deps.workspaces.diff(workspaceOf(ctx));
      if (changes.files.length === 0) return 'No changes yet.';
      const files = changes.files
        .map((f) => `${f.status} ${f.path} (+${f.additions ?? '?'} −${f.deletions ?? '?'})`)
        .join('\n');
      return `${files}\n\n${changes.patch}${changes.truncated ? '\n… (diff cut)' : ''}`;
    },
  }),

  run_check: define({
    description:
      'Run one of the checks (tests, linters) the owner allows for this repository, inside your worktree. Returns the exit code and the end of the output. The available checks are listed in your instructions.',
    input: z.object({ name: z.string().min(1).max(48) }),
    async run(ctx, input, deps) {
      const ws = workspaceOf(ctx);
      const n = ctx.checks ? ++ctx.checks.n : 1;
      const r = await deps.workspaces.check(ws, input.name, `${ws.id}:${n}`);
      const verdict =
        r.stopped === 'timeout'
          ? 'Stopped: took too long.'
          : r.exitCode === 0
            ? 'Passed (exit code 0).'
            : `Failed (exit code ${r.exitCode}).`;
      return `${verdict} ${Math.round(r.durationMs / 1000)} s.\n${r.truncated ? '… (start cut)\n' : ''}${r.output.slice(-8000)}`;
    },
  }),

  // ── Web research (M27): public pages only; what comes back is others' content, untrusted ──
  web_search: define({
    description:
      'Search the web with the owner’s search service. Returns titles, addresses, dates and snippets. Read the promising pages with read_web_page before relying on them.',
    input: z.object({
      query: z.string().trim().min(1).max(400),
      limit: z.number().int().min(1).max(10).optional(),
    }),
    async run(ctx, input, deps) {
      return deps.research.search(ctx.ownerId, ctx.runId, input.query, input.limit ?? 8);
    },
  }),

  read_web_page: define({
    description:
      'Read a public web page. It is kept as a numbered source [n] of this research: cite it by that number in submit_report, with exact quotes from the text. Long pages come in parts: pass start to read on.',
    input: z.object({
      url: z.string().trim().min(1).max(2000).describe('The full address, http or https'),
      start: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Character to start from, for the next part of a long page'),
    }),
    async run(ctx, input, deps) {
      return deps.research.read(ctx.ownerId, ctx.runId, input.url, input.start ?? 0);
    },
  }),

  submit_report: define({
    description:
      'Hand in the research report: summary, findings with exact quotes from numbered sources, contradictions between sources, a rating of each source and open questions. The server checks every quote against its source and tells you what to correct. Call it again with the whole report to replace it.',
    input: researchReportSchema,
    async run(ctx, input, deps) {
      return deps.research.submit(ctx.ownerId, ctx.runId, researchReportSchema.parse(input));
    },
  }),

  // ── Decision Registry (M32): read decisions, and propose new ones for the owner to decide ──
  list_decisions: define({
    description:
      "List the project's recorded decisions with their status (proposed, under review, approved, rejected, superseded, deprecated), reasons and rejected alternatives. Respect approved decisions; do not reopen rejected ones without new reasons.",
    input: z.object({ status: z.enum(DECISION_STATUSES).optional() }),
    async run(ctx, input, deps) {
      return deps.decisions.list(ctx.ownerId, ctx.projectId, input.status);
    },
  }),

  propose_decision: define({
    description:
      'Propose a decision for the project: what to decide, the context, the reasons and the alternatives you considered with why each was not chosen. It is only a proposal: the owner approves or rejects it.',
    input: createDecisionRequestSchema.omit({ status: true }),
    async run(ctx, input, deps) {
      return deps.decisions.propose(ctx.ownerId, ctx.projectId, ctx.runId, input);
    },
  }),

  // ── The agent team (M55): work across projects, tables, and the content calendar ──
  list_tasks: define({
    description:
      "List the owner's tasks across all projects: title, status (running, waiting for the owner, failed…), priority, project and age. Use it to see what is going on and what needs the owner.",
    input: z.object({
      open_only: z.boolean().default(true).describe('Only tasks that are not done (default)'),
    }),
    async run(ctx, input, deps) {
      return needs(deps.work).tasks(ctx.ownerId, input.open_only);
    },
  }),

  project_overview: define({
    description:
      'What needs the owner (approvals, proposed decisions, failed runs and workflows, sync problems), the work of the last 7 days and the costs of this month: for this project, or for every project.',
    input: z.object({
      scope: z.enum(['this_project', 'all_projects']).default('this_project'),
    }),
    async run(ctx, input, deps) {
      return needs(deps.work).overview(
        ctx.ownerId,
        input.scope === 'this_project' ? ctx.projectId : null,
      );
    },
  }),

  table_summary: define({
    description:
      'Summarise a CSV or TSV file from a project folder: rows, columns, sums, means, minimum and maximum of number columns, the most common values of text columns, and totals per group. Counted exactly: use these numbers instead of adding up yourself.',
    input: z.object({
      resource_id: resourceId,
      path: filePath,
      group_by: z.string().max(200).optional().describe('Column to give totals per value of'),
      sum: z
        .array(z.string().max(200))
        .max(10)
        .optional()
        .describe('Number columns to add up per group (default: all)'),
    }),
    async run(ctx, input, deps) {
      const r = await folder(ctx, deps, input.resource_id);
      const file = await deps.devices.readFile(ctx.ownerId, r.deviceId, {
        root: r.root,
        path: inside(r, input.path),
      });
      try {
        return summarizeTable(file.content, { groupBy: input.group_by, sum: input.sum });
      } catch (err) {
        throw new AppError(400, 'bad_table', err instanceof Error ? err.message : 'Bad table');
      }
    },
  }),

  marketing_calendar: define({
    description:
      "The owner's content calendar: every post with its channel, status (idea, draft, approved, posted), planned day and text. Read it before suggesting new posts, so you do not repeat one.",
    input: z.object({}),
    async run(ctx, _input, deps) {
      return needs(deps.marketing).calendar(ctx.ownerId);
    },
  }),

  draft_marketing_item: define({
    description:
      'Add a post to the content calendar as a draft. Nothing goes out: the owner reads it, changes it, approves it and posts it themselves.',
    input: marketingDraftSchema,
    async run(ctx, input, deps) {
      return needs(deps.marketing).draft(ctx.ownerId, ctx.runId, input);
    },
  }),

  marketing_numbers: define({
    description:
      "The product's own numbers: companies by plan, users, new sign-ups, revenue and activation in the last 30 days, and where sign-ups came from. Counts only, never names. Only when the owner allowed agents to read them.",
    input: z.object({}),
    async run(ctx, _input, deps) {
      return needs(deps.marketing).numbers(ctx.ownerId);
    },
  }),

  // ── Memory (M57) ──
  propose_memory: define({
    description:
      'Propose one thing for the owner\u2019s memory: a fact about their work, how they like things done, or a lesson from this task that will help next time. Only something useful later; never secrets, passwords or personal data of others. It is only a proposal: the owner keeps or discards it.',
    input: proposeMemorySchema,
    async run(ctx, input, deps) {
      return needs(deps.memory).propose(ctx.ownerId, ctx.projectId, ctx.runId, input);
    },
  }),

  // ── Desktop control (M26): the last resort; every action passes the owner's controls ──
  desktop_screenshot: define({
    description:
      'Look at the computer’s screen. Returns a screenshot; give positions for other desktop tools in its pixels. Look again whenever you are unsure what is on screen.',
    input: z.object({}),
    async run(ctx, _input, deps) {
      return deps.desktop.look(ctx.runId);
    },
  }),

  desktop_click: define({
    description:
      'Click at a point of the latest screenshot (its pixels). Returns the screen after the click.',
    input: z.object({
      x: screenX,
      y: screenY,
      button: z.enum(['left', 'right', 'middle']).optional(),
      double: z.boolean().optional().describe('Double-click'),
      purpose: purpose,
    }),
    async run(ctx, input, deps) {
      const button = input.button ?? 'left';
      return deps.desktop.act(ctx.runId, {
        tool: 'desktop_click',
        summary: `${input.double ? 'Double-click' : button === 'left' ? 'Click' : `${button[0]?.toUpperCase()}${button.slice(1)}-click`} at ${input.x},${input.y}${input.purpose ? `: ${input.purpose}` : ''}`,
        at: { x: input.x, y: input.y },
        action: (p) => ({
          action: 'click',
          x: p?.x ?? 0,
          y: p?.y ?? 0,
          button,
          double: input.double ?? false,
        }),
      });
    },
  }),

  desktop_type: define({
    description:
      'Type text where the keyboard focus is (click the field first). New lines press Enter. Never type passwords or other secrets.',
    input: z.object({ text: z.string().min(1).max(2000), purpose: purpose }),
    async run(ctx, input, deps) {
      const shown = input.text.length > 80 ? `${input.text.slice(0, 80)}…` : input.text;
      return deps.desktop.act(ctx.runId, {
        tool: 'desktop_type',
        summary: `Type "${shown}"${input.purpose ? `: ${input.purpose}` : ''}`,
        action: () => ({ action: 'type', text: input.text }),
      });
    },
  }),

  desktop_key: define({
    description:
      'Press a key or shortcut, e.g. "enter", "tab", "escape", "ctrl+s", "alt+tab". Modifiers: ctrl, alt, shift, win.',
    input: z.object({ combo: keyComboSchema, purpose: purpose }),
    async run(ctx, input, deps) {
      return deps.desktop.act(ctx.runId, {
        tool: 'desktop_key',
        summary: `Press ${input.combo}${input.purpose ? `: ${input.purpose}` : ''}`,
        action: () => ({ action: 'key', combo: input.combo }),
      });
    },
  }),

  desktop_scroll: define({
    description:
      'Scroll at a point of the latest screenshot. amount is in notches: positive scrolls down, negative up.',
    input: z.object({
      x: screenX,
      y: screenY,
      amount: z.number().int().min(-20).max(20),
      purpose: purpose,
    }),
    async run(ctx, input, deps) {
      return deps.desktop.act(ctx.runId, {
        tool: 'desktop_scroll',
        summary: `Scroll ${input.amount > 0 ? 'down' : 'up'} ${Math.abs(input.amount)} at ${input.x},${input.y}${input.purpose ? `: ${input.purpose}` : ''}`,
        at: { x: input.x, y: input.y },
        action: (p) => ({ action: 'scroll', x: p?.x ?? 0, y: p?.y ?? 0, amount: input.amount }),
      });
    },
  }),

  desktop_confirm: define({
    description:
      'Ask the owner before a step that sends, buys, pays, deletes, publishes, signs in or cannot be undone, and wait for the answer. Say exactly what you are about to do. Asks even when the owner only watches.',
    input: z.object({ about: z.string().trim().min(1).max(300) }),
    async run(ctx, input, deps) {
      return deps.desktop.confirm(ctx.runId, input.about);
    },
  }),
};

/** Tool specs for the model: name, description and the JSON Schema of the input. */
export function toolSpecs(names: readonly AgentTool[]): AgentToolSpec[] {
  return names.map((name) => {
    const schema = z.toJSONSchema(TOOLS[name].input) as Record<string, unknown>;
    // The "$schema" marker is not part of a tool's input schema.
    delete schema.$schema;
    return { name, description: TOOLS[name].description, inputSchema: schema };
  });
}

export const capOutput = (text: string) =>
  text.length > MAX_TOOL_OUTPUT
    ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n… (cut: ${text.length - MAX_TOOL_OUTPUT} more characters)`
    : text;

/**
 * Runs one tool call from the model. The model's input is untrusted: unknown or not-allowed tools
 * and invalid input become error results the model can read, never exceptions.
 */
export async function runTool(
  ctx: ToolContext,
  deps: ToolDeps,
  allowed: readonly string[],
  name: string,
  input: unknown,
): Promise<{ content: string; isError: boolean; image?: DesktopResult['image'] }> {
  if (!allowed.includes(name) || !(name in TOOLS)) {
    return { content: `The tool "${name}" is not available to this agent.`, isError: true };
  }
  const tool = TOOLS[name as AgentTool];
  const parsed = tool.input.safeParse(input);
  if (!parsed.success) {
    return {
      content: `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
      isError: true,
    };
  }
  try {
    const out = await tool.run(ctx, parsed.data, deps);
    if (typeof out === 'string') return { content: capOutput(out), isError: false };
    return {
      content: capOutput(out.text),
      isError: false,
      ...(out.image && { image: out.image }),
    };
  } catch (error) {
    const message = error instanceof AppError ? error.message : 'The tool failed unexpectedly.';
    return { content: message, isError: true };
  }
}
