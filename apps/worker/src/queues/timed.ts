import type { Processor } from 'bullmq';

/**
 * Wraps a processor so that every attempt reports its duration in seconds, failed ones included: BullMQ sets
 * finishedOn only on the last attempt, so the job's timestamps would leave a retried attempt without a sample.
 * Every argument is passed on, so a processor still gets BullMQ's token and abort signal.
 */
export function timed(processor: Processor, observe: (seconds: number) => void): Processor {
  return async (...args) => {
    const start = performance.now();
    try {
      return (await processor(...args)) as unknown;
    } finally {
      observe((performance.now() - start) / 1000);
    }
  };
}
