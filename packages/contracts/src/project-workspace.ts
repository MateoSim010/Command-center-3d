import { z } from 'zod';

/**
 * Adaptive project workspace (Phase 5 · M33, spec §5.3): the panels of a project page, how the
 * owner arranged them, and saved layouts to switch between.
 */

export const PROJECT_PANELS = [
  /** What needs the owner, work, knowledge and costs (M22). */
  'overview',
  /** Workstreams and conversations. */
  'chats',
  /** The project's agent runs. */
  'runs',
  /** The project's research (M27). */
  'research',
  /** Results kept for the project (M45). */
  'results',
  /** Linked folders, vaults and repositories. */
  'resources',
  /** Decision Registry (M32). */
  'decisions',
  /** Default model and budget. */
  'settings',
] as const;
export type ProjectPanelId = (typeof PROJECT_PANELS)[number];

export const PANEL_SIZES = ['half', 'full'] as const;
export type PanelSize = (typeof PANEL_SIZES)[number];

export const workspacePanelSchema = z.object({
  id: z.enum(PROJECT_PANELS),
  /** On wide screens: half or full width. Phones always show one column. */
  size: z.enum(PANEL_SIZES),
  /** Pinned panels stay at the top, in the owner's order, and never move by themselves. */
  pinned: z.boolean(),
  hidden: z.boolean(),
});
export type WorkspacePanel = z.infer<typeof workspacePanelSchema>;

export const workspaceSchema = z.object({
  /** In the owner's order. Panels missing here (added later) are shown after these. */
  panels: z
    .array(workspacePanelSchema)
    .max(PROJECT_PANELS.length)
    .refine((ps) => new Set(ps.map((p) => p.id)).size === ps.length, 'Each panel once'),
  /** Move unpinned panels with something waiting or running above quiet ones. */
  adaptive: z.boolean(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** The arrangement a project gets until the owner changes it. */
export const DEFAULT_WORKSPACE: Workspace = {
  panels: [
    { id: 'overview', size: 'full', pinned: true, hidden: false },
    { id: 'chats', size: 'full', pinned: false, hidden: false },
    { id: 'runs', size: 'half', pinned: false, hidden: false },
    { id: 'decisions', size: 'half', pinned: false, hidden: false },
    { id: 'research', size: 'half', pinned: false, hidden: false },
    { id: 'results', size: 'half', pinned: false, hidden: false },
    { id: 'resources', size: 'half', pinned: false, hidden: false },
    { id: 'settings', size: 'full', pinned: false, hidden: false },
  ],
  adaptive: true,
};

export const workspaceLayoutSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  workspace: workspaceSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type WorkspaceLayout = z.infer<typeof workspaceLayoutSchema>;

export const projectWorkspaceSchema = z.object({
  /** Null: the default arrangement. */
  workspace: workspaceSchema.nullable(),
  /** The saved layout it was set from, while unchanged since. */
  layoutId: z.uuid().nullable(),
});
export type ProjectWorkspace = z.infer<typeof projectWorkspaceSchema>;

/** Arrange the project's panels, apply a saved layout, or go back to the default (null). */
export const setProjectWorkspaceRequestSchema = z.union([
  z.object({ workspace: workspaceSchema.nullable() }),
  z.object({ layoutId: z.uuid() }),
]);
export type SetProjectWorkspaceRequest = z.infer<typeof setProjectWorkspaceRequestSchema>;

/** Saving under an existing name replaces that layout. */
export const saveWorkspaceLayoutRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  workspace: workspaceSchema,
});
export type SaveWorkspaceLayoutRequest = z.infer<typeof saveWorkspaceLayoutRequestSchema>;

export const projectWorkspaceResponseSchema = projectWorkspaceSchema;
export const workspaceLayoutResponseSchema = z.object({ layout: workspaceLayoutSchema });
export const listWorkspaceLayoutsResponseSchema = z.object({
  layouts: z.array(workspaceLayoutSchema),
});
