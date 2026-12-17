import type { Job } from 'bullmq';
import { timed } from './timed';

// The wrapper never reads the job, so a placeholder stands in for one.
const job = Object.create(null) as Job;

describe('timed', () => {
  it('passes the job, the token and the abort signal on, and returns the result', async () => {
    const signal = new AbortController().signal;
    const received: unknown[] = [];

    const result: unknown = await timed((...args) => {
      received.push(...args);
      return Promise.resolve('done');
    }, () => undefined)(job, 'token', signal);

    expect(received).toEqual([job, 'token', signal]);
    expect(result).toBe('done');
  });

  it('reports a duration for a failed attempt and rethrows its error', async () => {
    const seconds: number[] = [];
    const failing = timed(
      () => Promise.reject(new Error('boom')),
      (value) => {
        seconds.push(value);
      },
    );

    await expect(failing(job)).rejects.toThrow('boom');
    expect(seconds).toHaveLength(1);
    expect(seconds[0]).toBeGreaterThanOrEqual(0);
  });
});
