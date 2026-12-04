import { loadDatabaseConfig } from '@tripsight/db';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
const PORT_RULE = 'must be a port number from 1 to 65535';

// Every message is our own text: zod's defaults can quote the received value, and a value may be a secret.
const requiredOr = (rule: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined ? 'is required' : rule),
});

const workerEnv = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/, ...requiredOr('must be a redis:// or rediss:// URL') }),
  METRICS_PORT: z
    .string(requiredOr(PORT_RULE))
    .regex(/^\d+$/, PORT_RULE)
    .transform(Number)
    .refine((value) => value >= 1 && value <= 65535, PORT_RULE),
  LOG_LEVEL: z.enum(LOG_LEVELS, requiredOr(`must be one of ${LOG_LEVELS.join(', ')}`)),
});

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  metricsPort: number;
  logLevel: (typeof LOG_LEVELS)[number];
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const { databaseUrl } = loadDatabaseConfig(env);
  const parsed = workerEnv.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`Invalid environment: ${problems.join('; ')}`);
  }
  return {
    databaseUrl,
    redisUrl: parsed.data.REDIS_URL,
    metricsPort: parsed.data.METRICS_PORT,
    logLevel: parsed.data.LOG_LEVEL,
  };
}
