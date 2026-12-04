import { Inject, Injectable, Logger, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { Redis } from 'ioredis';

export const REDIS = 'REDIS';

@Injectable()
class RedisCloser implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit();
  }
}

export function redisProviders(redisUrl: string): Provider[] {
  return [
    {
      provide: REDIS,
      // Checked once at start, like PostgreSQL. lazyConnect makes connect() the check: it resolves only when
      // the server answers, and rejects when the first attempt fails.
      useFactory: async () => {
        const logger = new Logger('Redis');
        const redis = new Redis(redisUrl, { lazyConnect: true });
        let lastError: Error | undefined;
        // Without a listener ioredis prints errors to the console, outside the JSON log.
        redis.on('error', (error: Error) => {
          lastError = error;
          logger.warn(`connection error: ${error.message}`);
        });
        try {
          await redis.connect();
        } catch (error) {
          // connect() reports only "Connection is closed."; the error event says why. Stop the retries too.
          redis.disconnect();
          throw lastError ?? error;
        }
        return redis;
      },
    },
    RedisCloser,
  ];
}
