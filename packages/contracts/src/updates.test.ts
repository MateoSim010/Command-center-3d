import { describe, expect, it } from 'vitest';
import { updateAgentRequestSchema } from './agents.js';
import { updateDecisionRequestSchema } from './decisions.js';

/** A partial update must change only the fields sent: defaults would silently empty the rest. */
describe('partial updates', () => {
  it('leave out the fields that were not sent', () => {
    expect(updateAgentRequestSchema.parse({ name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(updateDecisionRequestSchema.parse({ title: 'New title' })).toEqual({
      title: 'New title',
    });
  });

  it('still refuse an empty update', () => {
    expect(updateAgentRequestSchema.safeParse({}).success).toBe(false);
    expect(updateDecisionRequestSchema.safeParse({}).success).toBe(false);
  });
});
