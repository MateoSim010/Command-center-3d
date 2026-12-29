import {
  type BackupSettings,
  backupResponseSchema,
  backupSettingsSchema,
  listBackupsResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

/** Backups (M37). */
export const backupKeys = { all: ['backups'] as const };

export function useBackups() {
  return useQuery({
    queryKey: backupKeys.all,
    queryFn: () => apiRequest('/api/v1/backups', { schema: listBackupsResponseSchema }),
    // While a backup is checked, look again now and then (live updates also refresh it).
    refetchInterval: (q) =>
      q.state.data?.running || q.state.data?.backups.some((b) => b.status === 'checking')
        ? 2000
        : false,
  });
}

export function useCreateBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/backups', { method: 'POST', schema: backupResponseSchema }),
    onSettled: () => qc.invalidateQueries({ queryKey: backupKeys.all }),
  });
}

export function useUpdateBackupSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<BackupSettings>) =>
      apiRequest('/api/v1/backups/settings', {
        method: 'PATCH',
        body,
        schema: z.object({ settings: backupSettingsSchema }),
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: backupKeys.all }),
  });
}
