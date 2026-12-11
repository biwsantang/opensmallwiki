import { defineConfig } from 'oxlint';
import { preset, recipes } from 'oxlint-plugin-arch/preset';

const configuration = preset({
  root: import.meta.dirname,
  folders: {
    'apps/cli': recipes.effect,
    'apps/action': recipes.effect,
    'packages/core': recipes.effect,
  },
});

export default defineConfig({
  ...configuration,
  ignorePatterns: [
    ...configuration.ignorePatterns,
    'packages/core/src/vendor/**',
    'tests/fixtures/**',
    'dist/**',
  ],
  overrides: [
    ...configuration.overrides,
    {
      files: ['**/*.{ts,tsx,mts,cts}'],
      rules: {
        'typescript/no-floating-promises': 'error',
        'typescript/no-misused-promises': 'error',
        'typescript/no-unsafe-argument': 'error',
        'typescript/no-unsafe-assignment': 'error',
        'typescript/no-unsafe-call': 'error',
        'typescript/no-unsafe-member-access': 'error',
        'typescript/no-unsafe-return': 'error',
        'typescript/no-unsafe-type-assertion': 'error',
        'effecttsgo/unstable-api-usage': 'off',
      },
    },
    {
      files: ['**/*.{test,spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'],
      rules: { 'vitest/no-focused-tests': 'error' },
    },
    {
      files: ['{apps/cli,apps/action,packages/core}/**/*.{ts,tsx,mts,cts}'],
      rules: {
        // Oxfmt owns wrapping and indentation for TypeScript.
        'arch/layout-arrow-body': 'off',
        'arch/layout-call-arguments': 'off',
        'arch/layout-object': 'off',
        'arch/layout-ternary': 'off',
        'arch/layout-type-arguments': 'off',
        'eslint-js/indent': 'off',
        'arch/layout-call-depth': ['error', { max: 3, callbacks: true }],
      },
    },
    {
      files: ['{apps/cli,apps/action,packages/core}/**/*'],
      rules: {
        'arch/copy-dashes': 'off',
        'arch/copy-hardcoded': 'off',
      },
    },
  ],
});
