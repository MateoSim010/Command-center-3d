import {
  type CreatePushSubscriptionRequest,
  listPushSubscriptionsResponseSchema,
  pushKeyResponseSchema,
  pushSubscriptionResponseSchema,
  testPushResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** Web Push (M62): the devices that get alerts while the app is closed. */
export const pushKeys = { devices: ['push', 'devices'] as const };

export const fetchPushKey = async () =>
  (await apiRequest('/api/v1/push/key', { schema: pushKeyResponseSchema })).publicKey;

export const createPushSubscription = async (body: CreatePushSubscriptionRequest) =>
  (
    await apiRequest('/api/v1/push/subscriptions', {
      method: 'POST',
      body,
      schema: pushSubscriptionResponseSchema,
    })
  ).subscription;

export const deletePushSubscription = (id: string) =>
  apiRequest(`/api/v1/push/subscriptions/${id}`, { method: 'DELETE' });

export function usePushDevices() {
  return useQuery({
    queryKey: pushKeys.devices,
    queryFn: async () =>
      (
        await apiRequest('/api/v1/push/subscriptions', {
          schema: listPushSubscriptionsResponseSchema,
        })
      ).subscriptions,
  });
}

export function useRemovePushDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deletePushSubscription,
    onSuccess: () => qc.invalidateQueries({ queryKey: pushKeys.devices }),
  });
}

export function useTestPush() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id?: string) =>
      apiRequest('/api/v1/push/test', {
        method: 'POST',
        body: id ? { id } : {},
        schema: testPushResponseSchema,
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: pushKeys.devices }),
  });
}
