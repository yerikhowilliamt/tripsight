import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { loadWorkerConfig } from './config';
import { startOpsServer } from './ops-server';
import { WorkerModule } from './worker.module';

async function start(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  // logger: false until pino takes over: Nest's own logger writes plain text, also when the start fails.
  // abortOnError: false, so that a failed start reaches the handler below instead of process.abort().
  // Nest declares its options as a class but reads them as a plain object.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
    logger: false,
    abortOnError: false,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);
  const ops = await startOpsServer(config.metricsPort);

  // Not enableShutdownHooks(): it ends the process with the signal or process.exit(). Here the process ends
  // on its own once the pool, the Redis client and the listener are closed, so an exit code of 0 shows they were.
  process.once('SIGTERM', () => {
    Promise.all([app.close(), new Promise((resolve) => ops.close(resolve))]).catch((error: unknown) => {
      logger.error(error, 'worker shutdown failed');
      process.exitCode = 1;
    });
  });
  // Written only now: a supervisor may send SIGTERM as soon as it reads this line.
  logger.log('worker started');
}

start().catch((error: unknown) => {
  // pino has already queued this line as an asynchronous fs.write, so its flushSync calls write nothing. The line
  // still arrives because Node finishes the work queued on its thread pool before the process ends (undocumented
  // behaviour; the start-failure tests read this line, so a change in it fails them).
  pino().fatal({ err: error }, 'worker failed to start');
  process.exit(1);
});
