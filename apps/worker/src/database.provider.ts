import { Inject, Injectable, Logger, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { createDatabase } from '@tripsight/db';

export const DATABASE = 'DATABASE';

@Injectable()
class DatabaseCloser implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: ReturnType<typeof createDatabase>) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}

export function databaseProviders(databaseUrl: string): Provider[] {
  return [
    {
      provide: DATABASE,
      // Checked once at start: an unreachable database stops the process instead of leaving it half alive.
      useFactory: async () => {
        const logger = new Logger('Database');
        const db = createDatabase(databaseUrl, (error) => {
          logger.warn(`idle connection closed: ${error.message}`);
        });
        try {
          await db.selectNoFrom((eb) => eb.val(1).as('one')).execute();
        } catch (error) {
          await db.destroy();
          throw error;
        }
        return db;
      },
    },
    DatabaseCloser,
  ];
}
