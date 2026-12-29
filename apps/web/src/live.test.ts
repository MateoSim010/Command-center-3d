import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { refresh } from './live.js';

describe('live updates', () => {
  it('fetches again when something changed while the first fetch was on its way', async () => {
    const qc = new QueryClient();
    let server = 'before';
    let calls = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ['runs', 'presence'],
      queryFn: async () => {
        calls++;
        const answer = server;
        await new Promise((r) => setTimeout(r, 20));
        return answer;
      },
    });
    const stop = observer.subscribe(() => undefined);
    server = 'after';
    refresh(qc, [['runs'], ['runs']]);
    await new Promise((r) => setTimeout(r, 100));
    expect(observer.getCurrentResult().data).toBe('after');
    expect(calls).toBe(2);

    // With data in hand, one change is one fetch.
    refresh(qc, [['runs']]);
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(3);
    stop();
    qc.clear();
  });
});
