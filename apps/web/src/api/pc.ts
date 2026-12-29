import { type ComputerAction, type PcActResponse, pcActResponseSchema } from '@acc/contracts';
import { apiRequest } from './client.js';

/** Quick actions on the owner's computer (M51): runs one action on the agent that is on. */
export function runComputerAction(
  action: ComputerAction,
  source: 'chat' | 'button',
): Promise<PcActResponse> {
  return apiRequest(`/api/v1/pc/act?source=${source}`, {
    method: 'POST',
    body: action,
    schema: pcActResponseSchema,
  });
}
