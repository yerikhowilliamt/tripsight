module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/{apps,packages}/*/src/**/*.spec.ts'],
  // Kysely 0.29 ships ES modules only and Jest cannot load them as they are, so it is
  // transpiled to CommonJS with the project's code. Types are checked by `npm run typecheck`.
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: { module: 'commonjs', target: 'ES2023', allowJs: true, isolatedModules: true, rootDir: __dirname },
      },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!kysely/)'],
  // The package's `main` is its build output, which does not exist before `npm run build`.
  moduleNameMapper: { '^@tripsight/db$': '<rootDir>/packages/db/src/index.ts' },
};
