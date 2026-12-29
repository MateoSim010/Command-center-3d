import { z } from 'zod';

export const componentStatusSchema = z.enum(['ok', 'error']);

export const healthResponseSchema = z.object({
  /** 'ok' when every component is healthy, otherwise 'degraded'. */
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  checkedAt: z.iso.datetime(),
  components: z.object({
    api: z.object({ status: componentStatusSchema }),
    database: z.object({
      status: componentStatusSchema,
      latencyMs: z.number().nonnegative().nullable(),
      /** Short, non-sensitive reason when status is 'error'. */
      message: z.string().optional(),
    }),
  }),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
