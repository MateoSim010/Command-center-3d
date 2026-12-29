import type { AUDIT_CATEGORIES } from '@acc/contracts';
import { listAuditEventsResponseSchema } from '@acc/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

const PAGE_SIZE = 50;

/** The user's audit log, newest first, loaded a page at a time. */
export function useAuditEvents(category: AuditCategory | null) {
  return useInfiniteQuery({
    queryKey: ['audit-events', category],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (category) params.set('category', category);
      if (pageParam) params.set('before', pageParam);
      return (
        await apiRequest(`/api/v1/audit-events?${params.toString()}`, {
          schema: listAuditEventsResponseSchema,
        })
      ).events;
    },
    getNextPageParam: (last) =>
      last.length === PAGE_SIZE ? (last.at(-1)?.createdAt ?? null) : null,
  });
}
