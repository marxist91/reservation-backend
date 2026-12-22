// .eslintrc.js
module.exports = {
  root: true,
  env: {
    node: true,
    es2021: true,
    jest: true,
  },
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'script', // CommonJS (require) instead of ES modules (import)
  },
  extends: [
    'eslint:recommended',
  ],
  rules: {
    'no-console': 'off', // Allow console in Node.js backend
    'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  },
ignorePatterns: [
  'node_modules/',
  'dist/',
  'coverage/',
  'routes/*temp*.js',
  'routes/*.backup',
  'routes/*.BAK',
  '*.config.js',
  'data/',
  '**/*.sock'
],
};
