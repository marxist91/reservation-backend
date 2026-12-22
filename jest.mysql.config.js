module.exports = {
  testEnvironment: 'node',
  watchman: false,
  testMatch: ['**/tests-mysql/**/*.test.js'],
  setupFiles: ['<rootDir>/tests-isolated/httpSetup.cjs', '<rootDir>/tests-mysql/environment.js'],
  testTimeout: 30000,
  maxWorkers: 1
};
