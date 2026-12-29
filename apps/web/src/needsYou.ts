import { useApprovals } from './api/git.js';
import { usePlans } from './api/plans.js';

/**
 * What waits for the owner right now (Phase 5 · M28): approvals that are pending and plans that
 * wait to be approved. Shown as a badge in the navigation and used for notifications.
 */
export function useNeedsYou(): { approvals: number; plans: number; total: number } {
  const approvals = useApprovals({ status: 'pending', limit: 100 }).data?.length ?? 0;
  const plans = usePlans().data?.filter((p) => p.status === 'draft').length ?? 0;
  return { approvals, plans, total: approvals + plans };
}
