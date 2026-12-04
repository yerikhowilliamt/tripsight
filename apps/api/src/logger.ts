import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';

export function loggerParams(level: string): Params {
  return {
    pinoHttp: {
      level,
      // The admin token travels in this header (System Design §8) and must never reach a log line.
      redact: ['req.headers.authorization'],
      // A new ID for every request: an ID sent by the client is not trusted.
      genReqId: () => randomUUID(),
    },
  };
}
