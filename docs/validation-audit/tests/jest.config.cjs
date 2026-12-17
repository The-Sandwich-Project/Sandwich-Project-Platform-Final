/**
 * Standalone Jest config for the validation-audit PROOF tests.
 *
 * These tests are INTENTIONALLY isolated from the main suite:
 *   - jest.config.js / jest.config.client.js never match this directory
 *     (their testMatch only covers the tests/ and server __tests__ folders), and
 *   - no package.json script references this file.
 *
 * Run manually from the repo root with:
 *   npx jest --config docs/validation-audit/tests/jest.config.cjs
 *
 * Open findings assert the CURRENT (buggy) behaviour: each passes while the gap
 * exists. Fixed findings were flipped to assert the input is now rejected.
 */
const path = require('path');
const root = path.resolve(__dirname, '../../..');

module.exports = {
  displayName: 'validation-audit-proofs',
  preset: 'ts-jest',
  rootDir: root,
  testEnvironment: 'node',
  // Relative glob: on Windows, '<rootDir>/...' is joined with backslashes, and a
  // backslash before '.worktrees' is read as an escape, so nothing would match.
  testMatch: ['**/docs/validation-audit/tests/**/*.test.ts'],
  // Ignore git worktrees nested inside this checkout so haste-map doesn't see two
  // package.json "rest-express". Anchored to rootDir so the config still works
  // when the checkout itself lives in a .worktrees/ folder.
  modulePathIgnorePatterns: [`^${root.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}[\\\\/]\\.worktrees[\\\\/]`],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(root, 'tsconfig.test.json'),
        useESM: true,
        diagnostics: false,
      },
    ],
  },
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/client/src/$1',
    '^@shared/(.*)$': '<rootDir>/shared/$1',
  },
  verbose: true,
  collectCoverage: false,
  testTimeout: 30000,
};
