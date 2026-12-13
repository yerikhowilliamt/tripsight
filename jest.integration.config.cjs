const unit = require('./jest.config.cjs');

module.exports = {
  ...unit,
  testMatch: ['<rootDir>/{apps,packages}/*/src/**/*.int-spec.ts'],
  // Each file starts its own container; the first run also pulls the image.
  testTimeout: 60_000,
  // Jest's default (CPUs - 1) started 7 PostGIS containers at once on an 8-core machine; on a busy Docker VM
  // their start passed the 120 s health check. A fixed limit keeps the container count the same on every machine.
  maxWorkers: 2,
};
