import {
  type ExportPluginRequest,
  installedPluginResponseSchema,
  listPluginsResponseSchema,
  pluginPreviewResponseSchema,
  pluginSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { agentKeys } from './agents.js';
import { apiRequest } from './client.js';
import { integrationKeys } from './integrations.js';
import { workflowKeys } from './workflows.js';

/** Plugins (M41). */
export const pluginKeys = { all: ['plugins'] as const };

export function usePlugins() {
  return useQuery({
    queryKey: pluginKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/plugins', { schema: listPluginsResponseSchema })).plugins,
  });
}

export function useInspectPlugin() {
  return useMutation({
    mutationFn: async (plugin: unknown) =>
      (
        await apiRequest('/api/v1/plugins/inspect', {
          method: 'POST',
          body: { plugin },
          schema: pluginPreviewResponseSchema,
        })
      ).preview,
  });
}

/** What a plugin adds shows up in Agents, Integrations and Workflows too. */
function useRefreshAll() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [pluginKeys.all, agentKeys.agents, integrationKeys.all, workflowKeys.all].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
}

export function useInstallPlugin() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: async (body: { plugin: unknown; approvedHash: string; repositoryId?: string }) =>
      (
        await apiRequest('/api/v1/plugins', {
          method: 'POST',
          body,
          schema: installedPluginResponseSchema,
        })
      ).plugin,
    onSuccess: refresh,
  });
}

export function useRemovePlugin() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/api/v1/plugins/${id}`, {
        method: 'DELETE',
        schema: z.object({
          keptWorkflows: z.array(z.object({ repositoryId: z.string(), file: z.string() })),
        }),
      }),
    onSuccess: refresh,
  });
}

export function useMakePlugin() {
  return useMutation({
    mutationFn: async (body: ExportPluginRequest) =>
      (
        await apiRequest('/api/v1/plugins/export', {
          method: 'POST',
          body,
          schema: z.object({ plugin: pluginSchema }),
        })
      ).plugin,
  });
}
