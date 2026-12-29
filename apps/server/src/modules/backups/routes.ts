import { BACKUP_FILE_PATTERN } from '@acc/contracts';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/guard.js';
import type { BackupService } from './service.js';

const nameParams = z.object({ name: z.string().regex(BACKUP_FILE_PATTERN) });

/** Backups (Phase 6 · M37, TDR 0043). */
export const backupRoutes: FastifyPluginCallback<{ backups: BackupService }> = (
  app,
  opts,
  done,
) => {
  const { backups } = opts;

  app.get('/api/v1/backups', async (request) => {
    const user = requireUser(request);
    return backups.list(user.id);
  });

  /** Writes a backup; the restore check goes on after the answer. */
  app.post('/api/v1/backups', async (request, reply) => {
    const user = requireUser(request);
    const { backup, done: checked } = await backups.create(user.id);
    checked.catch((err: unknown) => request.log.error({ err }, 'backup check failed'));
    return reply.status(201).send({ backup });
  });

  app.patch('/api/v1/backups/settings', async (request) => {
    const user = requireUser(request);
    return { settings: await backups.updateSettings(user.id, request.body) };
  });

  app.get('/api/v1/backups/:name/download', async (request, reply) => {
    const user = requireUser(request);
    const { name } = nameParams.parse(request.params);
    const { size, stream } = await backups.file(user.id, name);
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-length', size)
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(stream);
  });

  done();
};
