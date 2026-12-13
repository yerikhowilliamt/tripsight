import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { AppModule } from './app.module';
import { loadApiConfig } from './config';
import { startMetricsServer } from './metrics-server';

async function start(): Promise<void> {
  const config = loadApiConfig(process.env);
  // logger: false until pino takes over: Nest's own logger writes plain text, also when the start fails.
  // abortOnError: false, so that a failed start reaches the handler below instead of process.abort().
  // Nest declares its options as a class but reads them as a plain object.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule.register(config), { logger: false, abortOnError: false });
  const logger = app.get(Logger);
  app.useLogger(logger);
  await app.listen(config.port);
  const metrics = await startMetricsServer(config.metricsPort);

  // Not enableShutdownHooks(): it ends the process with the signal or process.exit(). Here the process ends
  // on its own once the pool and both listeners are closed, so an exit code of 0 shows they were.
  process.once('SIGTERM', () => {
    Promise.all([app.close(), new Promise((resolve) => metrics.close(resolve))]).catch((error: unknown) => {
      logger.error(error, 'api shutdown failed');
      process.exitCode = 1;
    });
  });
  // Written only now: a supervisor may send SIGTERM as soon as it reads this line.
  logger.log('api started');
}

start().catch((error: unknown) => {
  // pino has already queued this line as an asynchronous fs.write, so its flushSync calls write nothing. The line
  // still arrives because Node finishes the work queued on its thread pool before the process ends (undocumented
  // behaviour; the start-failure tests read this line, so a change in it fails them).
  pino().fatal({ err: error }, 'api failed to start');
  process.exit(1);
});
