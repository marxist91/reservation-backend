module.exports = {
  testEnvironment: "node",
  watchman: false,
  testMatch: ["**/tests-isolated/**/*.test.js"],
  setupFiles: ['<rootDir>/tests-isolated/httpSetup.cjs'],
  clearMocks: true,
  testTimeout: 10000
};
