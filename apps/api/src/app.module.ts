import { Module, type DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { ApiConfig } from './config';
import { databaseProviders } from './database.provider';
import { HealthController } from './health.controller';
import { loggerParams } from './logger';

@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a Nest module is a decorated class by design
export class AppModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [LoggerModule.forRoot(loggerParams(config.logLevel))],
      controllers: [HealthController],
      providers: databaseProviders(config.databaseUrl),
    };
  }
}
