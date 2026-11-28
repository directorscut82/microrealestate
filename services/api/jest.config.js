export default {
  collectCoverage: true,
  collectCoverageFrom: ['./src/**/*.{js,ts}'],
  coverageDirectory: 'coverage',
  coverageProvider: 'v8',
  extensionsToTreatAsEsm: ['.ts'],
  testMatch: ['**/src/**/__tests__/**/*.test.js'],
  moduleFileExtensions: ['ts', 'js', 'cjs', 'json'],
  // Some forty suites import a manager in a beforeAll (seconds of module loading).
  // With jest's default of 5 s, a busy machine turned that into «Exceeded timeout
  // of 5000 ms for a hook» in a suite that had nothing wrong: one such false red
  // cost a 33-minute check on 2026-11-28. A test that really hangs still fails.
  testTimeout: 30000,
  moduleNameMapper: {
    // winston / express-winston / jsonwebtoken are mocked. This package is
    // `type: module`, so a `.js` manual mock is loaded as ESM — and the REAL
    // express-winston is CommonJS and `require()`s winston, which threw
    // ERR_REQUIRE_ESM the moment any suite imported @microrealestate/common
    // (i.e. nearly all of them). The fix: author the mocks as `.cjs` (always
    // CommonJS regardless of package `type`) and redirect the bare specifiers
    // here so the real CJS packages never load. A stale Jest transform cache
    // masked this for a while; `--clearCache` surfaced it.
    '^winston$': '<rootDir>/src/__mocks__/winston.cjs',
    '^express-winston$': '<rootDir>/src/__mocks__/express-winston.cjs',
    '^jsonwebtoken$': '<rootDir>/src/__mocks__/jsonwebtoken.cjs',
    // nanoid@5 is ESM-only and occupantmanager imports customAlphabet from it.
    '^nanoid$': '<rootDir>/src/__mocks__/nanoid.cjs',
    '^(\\.{1,2}/.*)\\.js$': '$1'
  },
  transform: {
    '^.+\\.(js|ts|cjs)$': [
      '@swc/jest',
      {
        jsc: { parser: { syntax: 'typescript' } },
        module: { type: 'es6' }
      }
    ]
  }
};
