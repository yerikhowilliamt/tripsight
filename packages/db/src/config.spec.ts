import { loadDatabaseConfig } from './config';

describe('loadDatabaseConfig', () => {
  it('returns the URL when DATABASE_URL is a postgres URL', () => {
    const url = 'postgres://tripsight:fake-password@127.0.0.1:5434/tripsight';

    expect(loadDatabaseConfig({ DATABASE_URL: url })).toEqual({ databaseUrl: url });
  });

  it('names the variable when DATABASE_URL is missing', () => {
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL/);
  });

  it('names the variable and does not print the value when DATABASE_URL is malformed', () => {
    const malformed = 'mysql://tripsight:fake-secret-password-123@127.0.0.1/tripsight';

    let message = '';
    try {
      loadDatabaseConfig({ DATABASE_URL: malformed });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('fake-secret-password-123');
    expect(message).not.toContain(malformed);
  });
});
