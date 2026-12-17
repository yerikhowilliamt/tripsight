import { Module, type DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { WorkerConfig } from './config';
import { databaseProviders } from './database.provider';
import { loggerParams } from './logger';
import { PartitionsJob } from './maintenance/partitions.processor';
import { queueProviders } from './queues/queues.module';
import { redisProviders } from './redis.provider';

@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a Nest module is a decorated class by design
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [LoggerModule.forRoot(loggerParams(config.logLevel))],
      providers: [
        ...databaseProviders(config.databaseUrl),
        ...redisProviders(config.redisUrl),
        ...queueProviders(config.redisUrl),
        PartitionsJob,
      ],
    };
  }
}
