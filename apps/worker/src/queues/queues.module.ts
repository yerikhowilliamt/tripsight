import { Logger, type BeforeApplicationShutdown, type Provider } from '@nestjs/common';
import { Queue, Worker, type DefaultJobOptions, type Processor } from 'bullmq';
import { Redis } from 'ioredis';
import { Counter, Gauge, Histogram } from 'prom-client';
import { REDIS } from '../redis.provider';

export const QUEUES = 'QUEUES';

// Retries let a start-up job survive a database that is briefly unreachable; the age limits keep finished jobs
// from filling Redis, which runs with noeviction (System Design §9). A queue may override them.
const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};
const COUNTED_STATES = ['waiting', 'active', 'failed', 'delayed'] as const;

// Labelled by queue name only: a job id or a job name would grow without bound (Grafana Cloud's series limit).
const liveQueues = new Map<Queue, Redis>();
const SCRAPE_LIMIT_MS = 2000;

async function countsWithin(queue: Queue): Promise<Record<string, number> | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, SCRAPE_LIMIT_MS);
  });
  try {
    return await Promise.race([queue.getJobCounts(...COUNTED_STATES).catch(() => undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}

new Gauge({
  name: 'queue_jobs',
  help: 'Jobs per queue and state',
  labelNames: ['queue', 'state'],
  async collect() {
    // A queue whose Redis cannot be reached has no series, instead of a stale one.
    this.reset();
    for (const [queue, connection] of liveQueues) {
      // With maxRetriesPerRequest: null ioredis holds a command until Redis is back, so a scrape that sent one
      // would hang the whole /metrics (NFR-5). Skip a connection that is not ready, and bound the rest.
      if (connection.status !== 'ready') continue;
      const counts = await countsWithin(queue);
      if (counts === undefined) continue;
      for (const state of COUNTED_STATES) this.set({ queue: queue.name, state }, counts[state] ?? 0);
    }
  },
});
const jobDuration = new Histogram({
  name: 'queue_job_duration_seconds',
  help: 'Time a job attempt spent running, failed attempts included',
  labelNames: ['queue'],
  buckets: [0.05, 0.1, 0.5, 1, 5, 15, 60, 300, 900],
});
const jobFailures = new Counter({
  name: 'queue_job_failures_total',
  help: 'Failed job attempts',
  labelNames: ['queue'],
});

/** Every BullMQ queue and its Worker, on one Redis connection of their own, closed together at shutdown. */
export class QueueRegistry implements BeforeApplicationShutdown {
  private readonly logger = new Logger('Queues');
  // BullMQ needs maxRetriesPerRequest: null for its blocking commands, so the app's own Redis client cannot serve.
  private readonly connection: Redis;
  private readonly started: { queue: Queue; worker: Worker }[] = [];

  constructor(redisUrl: string) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    // Without a listener ioredis prints errors to the console, outside the JSON log.
    this.connection.on('error', (error: Error) => {
      this.logger.warn(`connection error: ${error.message}`);
    });
  }

  register(name: string, processor: Processor): Queue {
    const queue = new Queue(name, { connection: this.connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
    // Timed here, not from the job's timestamps: BullMQ sets finishedOn only on the last attempt, so a failed
    // attempt that is retried would leave no sample.
    const timed: Processor = async (job, token) => {
      const start = performance.now();
      try {
        return (await processor(job, token)) as unknown;
      } finally {
        jobDuration.observe({ queue: name }, (performance.now() - start) / 1000);
      }
    };
    const worker = new Worker(name, timed, { connection: this.connection });
    const logError = (error: Error): void => {
      this.logger.warn(`${name}: ${error.message}`);
    };
    queue.on('error', logError);
    worker.on('error', logError);
    jobFailures.inc({ queue: name }, 0);
    worker.on('failed', (job, error) => {
      jobFailures.inc({ queue: name });
      this.logger.warn(`${name}: job ${job?.name ?? '?'} failed: ${error.message}`);
    });
    liveQueues.set(queue, this.connection);
    this.started.push({ queue, worker });
    return queue;
  }

  // beforeApplicationShutdown, not onApplicationShutdown: Nest runs it before every onApplicationShutdown, so a
  // job that is still running finishes while the database pool is open.
  async beforeApplicationShutdown(): Promise<void> {
    for (const { queue, worker } of this.started.reverse()) {
      await worker.close();
      await queue.close();
      liveQueues.delete(queue);
    }
    await this.connection.quit();
  }
}

export function queueProviders(redisUrl: string): Provider[] {
  return [
    {
      provide: QUEUES,
      // Depends on REDIS only so that its start-up check runs first: an unreachable Redis stops the start there.
      useFactory: () => new QueueRegistry(redisUrl),
      inject: [REDIS],
    },
  ];
}
