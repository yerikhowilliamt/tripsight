const unit = require('./jest.config.cjs');

module.exports = {
  ...unit,
  testMatch: ['<rootDir>/{apps,packages}/*/src/**/*.int-spec.ts'],
  // Each file starts its own container; the first run also pulls the image.
  testTimeout: 60_000,
};
