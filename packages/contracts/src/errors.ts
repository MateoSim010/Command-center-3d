import { z } from 'zod';

/** Standard error body for every non-2xx API response (docs/architecture.md §6). */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
