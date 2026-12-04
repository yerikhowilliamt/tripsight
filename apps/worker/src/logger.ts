import type { Params } from 'nestjs-pino';

// The worker serves no requests, so only the level is set; the api's logger adds request IDs and redaction.
export function loggerParams(level: string): Params {
  return { pinoHttp: { level } };
}
