import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

/** An error whose code and message are safe to show to the client. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const unauthorized = () =>
  new AppError(401, 'unauthorized', 'You need to sign in to do that');

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    void reply.status(404).send({
      error: { code: 'not_found', message: `Route ${request.method} ${request.url} not found` },
    });
  });

  app.setErrorHandler((error: FastifyError | AppError | ZodError | Error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const field = issue?.path.join('.');
      return reply.status(400).send({
        error: {
          code: 'validation_error',
          message: issue
            ? field
              ? `${field}: ${issue.message}`
              : issue.message
            : 'Invalid request',
        },
      });
    }
    const statusCode =
      'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (statusCode >= 500) {
      request.log.error(error);
      return reply
        .status(500)
        .send({ error: { code: 'internal_error', message: 'Internal server error' } });
    }
    // Framework errors (malformed JSON, rate limit, payload too large) carry safe messages.
    return reply.status(statusCode).send({
      error: {
        code: statusCode === 429 ? 'rate_limited' : 'bad_request',
        message: error.message,
      },
    });
  });
}
