import { loadDatabaseConfig } from '@tripsight/db';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
const PORT_RULE = 'must be a port number from 1 to 65535';

// Every message is our own text: zod's defaults can quote the received value, and a value may be a secret.
const requiredOr = (rule: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined ? 'is required' : rule),
});

const port = z
  .string(requiredOr(PORT_RULE))
  .regex(/^\d+$/, PORT_RULE)
  .transform(Number)
  .refine((value) => value >= 1 && value <= 65535, PORT_RULE);

const apiEnv = z
  .object({
    PORT: port,
    METRICS_PORT: port,
    LOG_LEVEL: z.enum(LOG_LEVELS, requiredOr(`must be one of ${LOG_LEVELS.join(', ')}`)),
  })
  // System Design §8: /metrics stays on the internal network, so it must never share the public port.
  .refine((env) => env.METRICS_PORT !== env.PORT, { path: ['METRICS_PORT'], error: 'must differ from PORT' });

export interface ApiConfig {
  databaseUrl: string;
  port: number;
  metricsPort: number;
  logLevel: (typeof LOG_LEVELS)[number];
}

export function loadApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const { databaseUrl } = loadDatabaseConfig(env);
  const parsed = apiEnv.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`Invalid environment: ${problems.join('; ')}`);
  }
  return {
    databaseUrl,
    port: parsed.data.PORT,
    metricsPort: parsed.data.METRICS_PORT,
    logLevel: parsed.data.LOG_LEVEL,
  };
}
