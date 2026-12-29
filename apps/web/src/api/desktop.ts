import {
  type DesktopControlRequest,
  desktopSessionResponseSchema,
  desktopStatusSchema,
  listDesktopSessionsResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

/** Desktop control (M26): sessions of runs that operate a computer, and the owner's controls. */
export const desktopKeys = {
  all: ['desktop'] as const,
  sessions: ['desktop', 'sessions'] as const,
  status: (deviceId: string) => ['desktop', 'status', deviceId] as const,
};

export function useDesktopSessions() {
  return useQuery({
    queryKey: desktopKeys.sessions,
    queryFn: async () =>
      (
        await apiRequest('/api/v1/desktop/sessions', {
          schema: listDesktopSessionsResponseSchema,
        })
      ).sessions,
    // Live updates refresh this at once; polling is the fallback.
    refetchInterval: 3000,
  });
}

/** Whether a computer can be operated now (for the start form). */
export function useDesktopStatus(deviceId: string) {
  return useQuery({
    queryKey: desktopKeys.status(deviceId),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/devices/${deviceId}/desktop`, {
          schema: z.object({ status: desktopStatusSchema }),
        })
      ).status,
    enabled: !!deviceId,
    refetchInterval: 10_000,
  });
}

export function useDesktopControl(runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: DesktopControlRequest) =>
      (
        await apiRequest(`/api/v1/desktop/sessions/${runId}/control`, {
          method: 'POST',
          body,
          schema: desktopSessionResponseSchema,
        })
      ).session,
    onSuccess: () => void qc.invalidateQueries({ queryKey: desktopKeys.sessions }),
  });
}

/** The latest screenshot; the time makes the browser fetch each new one. */
export const desktopFrameUrl = (runId: string, at: string) =>
  `/api/v1/desktop/sessions/${runId}/frame?at=${encodeURIComponent(at)}`;
