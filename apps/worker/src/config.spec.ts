import { loadWorkerConfig } from './config';

const valid = {
  DATABASE_URL: 'postgres://tripsight:fake-password@127.0.0.1:5434/tripsight',
  REDIS_URL: 'redis://127.0.0.1:6379',
  METRICS_PORT: '9465',
  LOG_LEVEL: 'info',
};

function errorMessage(env: NodeJS.ProcessEnv): string {
  try {
    loadWorkerConfig(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected loadWorkerConfig to throw');
}

describe('loadWorkerConfig', () => {
  it('returns the config when every variable is valid', () => {
    expect(loadWorkerConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      redisUrl: valid.REDIS_URL,
      metricsPort: 9465,
      logLevel: 'info',
    });
  });

  it.each(Object.keys(valid))('names %s when it is missing', (name) => {
    const env = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== name));

    expect(errorMessage(env)).toContain(name);
  });

  it.each([
    ['REDIS_URL', 'http://:fake-secret-password-456@127.0.0.1:6379'],
    ['METRICS_PORT', 'not-a-port-abc'],
    ['LOG_LEVEL', 'very-loud'],
    ['DATABASE_URL', 'mysql://tripsight:fake-secret-password-123@127.0.0.1/tripsight'],
  ])('names %s and never prints the value when it is %s', (name, value) => {
    const message = errorMessage({ ...valid, [name]: value });

    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });
});
