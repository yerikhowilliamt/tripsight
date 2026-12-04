import { z } from 'zod';

const databaseEnv = z.object({
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: (issue) =>
      issue.input === undefined ? 'is required' : 'must be a postgres:// or postgresql:// URL',
  }),
});

export function loadDatabaseConfig(env: NodeJS.ProcessEnv): { databaseUrl: string } {
  const parsed = databaseEnv.safeParse(env);
  if (!parsed.success) {
    // Built from the variable name and our own text only: the URL carries a password.
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new Error(`Invalid environment: ${problems.join('; ')}`);
  }
  return { databaseUrl: parsed.data.DATABASE_URL };
}
