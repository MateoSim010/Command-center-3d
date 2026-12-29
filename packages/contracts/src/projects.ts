import { z } from 'zod';

const name = z.string().trim().min(1, 'Name is required').max(120);
const description = z.string().trim().max(2000);

export const workstreamSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
});
export type Workstream = z.infer<typeof workstreamSchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  /** Model for this project's replies unless the user picks one; null = automatic. */
  defaultModel: z.string().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  /** Paused: no agent or workflow run starts in this project (TDR 0032). */
  pausedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  conversationCount: z.number().int().nonnegative(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectDetailSchema = projectSchema.extend({
  workstreams: z.array(workstreamSchema),
});
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const createProjectRequestSchema = z.object({
  name,
  description: description.default(''),
});
export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;

export const updateProjectRequestSchema = z
  .object({
    name,
    description,
    archived: z.boolean(),
    paused: z.boolean(),
    defaultModel: z.string().min(1).max(100).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateProjectRequest = z.input<typeof updateProjectRequestSchema>;

export const listProjectsQuerySchema = z.object({
  archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export const listProjectsResponseSchema = z.object({ projects: z.array(projectSchema) });
export const projectResponseSchema = z.object({ project: projectDetailSchema });

export const createWorkstreamRequestSchema = z.object({ name: z.string().trim().min(1).max(80) });
export type CreateWorkstreamRequest = z.input<typeof createWorkstreamRequestSchema>;
export const workstreamResponseSchema = z.object({ workstream: workstreamSchema });
