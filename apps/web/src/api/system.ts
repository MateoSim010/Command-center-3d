import { maintenanceResponseSchema, systemHealthResponseSchema } from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** System health (M38). */
export const systemKeys = { health: ['system', 'health'] as const };

export function useSystemHealth() {
  return useQuery({
    queryKey: systemKeys.health,
    queryFn: () => apiRequest('/api/v1/system/health', { schema: systemHealthResponseSchema }),
    refetchInterval: 30_000,
  });
}

export function useRunMaintenance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/system/maintenance', {
        method: 'POST',
        schema: maintenanceResponseSchema,
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: systemKeys.health }),
  });
}
