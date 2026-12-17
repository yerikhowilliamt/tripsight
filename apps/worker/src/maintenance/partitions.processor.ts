import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ensureObservationPartitions } from '@tripsight/db';
import { DATABASE } from '../database.provider';
import { amsterdamDate } from './amsterdam-date';
import { QUEUES, type QueueRegistry } from '../queues/queues.module';

const QUEUE = 'maintenance';
const JOB = 'ensure-observation-partitions';
// Daily at 01:00 UTC, before the 02:30 UTC backup and the 03:30 UTC GTFS load. Not `every`: its
// phase would follow the time of the first start. A day that a worker misses is made up the next day.
const SCHEDULE = { pattern: '0 1 * * *', tz: 'UTC' };
@Injectable()
export class PartitionsJob implements OnModuleInit {
  private readonly logger = new Logger('Maintenance');

  constructor(
    @Inject(DATABASE) private readonly db: Parameters<typeof ensureObservationPartitions>[0],
    @Inject(QUEUES) private readonly queues: QueueRegistry,
  ) {}

  async onModuleInit(): Promise<void> {
    const queue = this.queues.register(QUEUE, async () => {
      const created = await ensureObservationPartitions(this.db, amsterdamDate(new Date()));
      this.logger.log(`observation partitions ensured, created: ${created.join(', ') || 'none'}`);
    });
    // One scheduler per id, however many workers start: upserting is idempotent.
    await queue.upsertJobScheduler('observation-partitions', SCHEDULE, { name: JOB });
    // And once now, so that a worker that starts on the last day of a month does not wait for 01:00 UTC.
    await queue.add(JOB, {});
  }
}
