import {
  listDevicesResponseSchema,
  listFilesResultSchema,
  pairingCodeResponseSchema,
  readFileResultSchema,
} from '@acc/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const deviceKeys = {
  all: ['devices'] as const,
  files: (id: string, root: string, path: string) => ['devices', id, 'files', root, path] as const,
  file: (id: string, root: string, path: string) => ['devices', id, 'file', root, path] as const,
};

/** Paired computers. Polled, so a starting or stopping agent shows up without a reload. */
export function useDevices() {
  return useQuery({
    queryKey: deviceKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/devices', { schema: listDevicesResponseSchema })).devices,
    refetchInterval: 5000,
  });
}

export function useCreatePairingCode() {
  return useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/devices/pairing-codes', {
        method: 'POST',
        schema: pairingCodeResponseSchema,
      }),
  });
}

export function useRemoveDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: deviceKeys.all }),
  });
}

const query = (root: string, path: string) => new URLSearchParams({ root, path }).toString();

export function useDeviceFiles(id: string, root: string | null, path: string) {
  return useQuery({
    queryKey: deviceKeys.files(id, root ?? '', path),
    queryFn: () =>
      apiRequest(`/api/v1/devices/${id}/files?${query(root ?? '', path)}`, {
        schema: listFilesResultSchema,
      }),
    enabled: root !== null,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useDeviceFile(id: string, root: string | null, path: string | null) {
  return useQuery({
    queryKey: deviceKeys.file(id, root ?? '', path ?? ''),
    queryFn: () =>
      apiRequest(`/api/v1/devices/${id}/file?${query(root ?? '', path ?? '')}`, {
        schema: readFileResultSchema,
      }),
    enabled: root !== null && path !== null,
    retry: false,
  });
}

/** A file's bytes from a paired computer (M44: 3D models). */
export function fetchDeviceFileBytes(id: string, root: string, path: string) {
  return apiRequest<ArrayBuffer>(`/api/v1/devices/${id}/file/raw?${query(root, path)}`, {
    bytes: true,
  });
}
