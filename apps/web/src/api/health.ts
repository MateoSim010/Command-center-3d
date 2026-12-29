import { type HealthResponse, healthResponseSchema } from '@acc/contracts';

export type HealthResult =
  { kind: 'ok'; health: HealthResponse } | { kind: 'unreachable'; message: string };

/**
 * Fetches /api/health. A 503 still carries a valid body (degraded), so the body is parsed
 * whatever the status; only network errors or malformed bodies count as unreachable.
 */
export async function fetchHealth(fetchImpl: typeof fetch = fetch): Promise<HealthResult> {
  try {
    const res = await fetchImpl('/api/health', { headers: { accept: 'application/json' } });
    const parsed = healthResponseSchema.safeParse(await res.json());
    if (!parsed.success)
      return { kind: 'unreachable', message: `Unexpected response (${res.status})` };
    return { kind: 'ok', health: parsed.data };
  } catch {
    return { kind: 'unreachable', message: 'API server is not reachable' };
  }
}
