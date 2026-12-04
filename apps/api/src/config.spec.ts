import { loadApiConfig } from './config';

const valid = {
  DATABASE_URL: 'postgres://tripsight:fake-password@127.0.0.1:5434/tripsight',
  PORT: '3001',
  METRICS_PORT: '9464',
  LOG_LEVEL: 'info',
};

function errorMessage(env: NodeJS.ProcessEnv): string {
  try {
    loadApiConfig(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected loadApiConfig to throw');
}

describe('loadApiConfig', () => {
  it('returns the config when every variable is valid', () => {
    expect(loadApiConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      port: 3001,
      metricsPort: 9464,
      logLevel: 'info',
    });
  });

  it.each(Object.keys(valid))('names %s when it is missing', (name) => {
    const env = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== name));

    expect(errorMessage(env)).toContain(name);
  });

  it.each([
    ['PORT', 'not-a-port-abc'],
    ['PORT', '70000'],
    ['METRICS_PORT', '0'],
    ['LOG_LEVEL', 'very-loud'],
    ['DATABASE_URL', 'mysql://tripsight:fake-secret-password-123@127.0.0.1/tripsight'],
  ])('names %s and never prints the value when it is %s', (name, value) => {
    const message = errorMessage({ ...valid, [name]: value });

    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });

  it('rejects METRICS_PORT equal to PORT, so /metrics never lands on the public port', () => {
    expect(errorMessage({ ...valid, METRICS_PORT: valid.PORT })).toContain('METRICS_PORT');
  });
});
