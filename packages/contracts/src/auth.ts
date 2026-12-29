import { z } from 'zod';

/** Name of the custom header every state-changing request must carry (CSRF defence). */
export const CSRF_HEADER = 'x-acc-request';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

const email = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());

const password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH);

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  createdAt: z.iso.datetime(),
});
export type User = z.infer<typeof userSchema>;

export const registerRequestSchema = z.object({
  email,
  password,
  displayName: z.string().trim().min(1).max(100),
});
export type RegisterRequest = z.input<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email,
  // No minimum here: never tell an attacker which policy a stored password follows.
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.input<typeof loginRequestSchema>;

export const authStatusResponseSchema = z.object({
  /** True while no account exists; the UI then shows first-run setup. */
  setupRequired: z.boolean(),
  user: userSchema.nullable(),
});
export type AuthStatusResponse = z.infer<typeof authStatusResponseSchema>;

export const authUserResponseSchema = z.object({ user: userSchema });
export type AuthUserResponse = z.infer<typeof authUserResponseSchema>;
