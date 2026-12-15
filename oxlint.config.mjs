import { builtinModules } from 'node:module';
import { recommended as effectTsgo } from '@effect/tsgo/oxlint-presets';
import { concurrencySafety, effectComposition } from '@opsydyn/oxlint-effect';
import { defineConfig } from 'oxlint';

export default defineConfig({
  options: effectTsgo.options,
  plugins: [...effectTsgo.plugins, 'typescript', 'vitest'],
  jsPlugins: [...effectComposition.jsPlugins],
  categories: { correctness: 'error' },
  ignorePatterns: [
    'tests/fixtures/**',
    'dist/**',
  ],
  rules: {
    // Effect's Vitest integrations wrap the standard test and assertion APIs.
    'vitest/expect-expect': 'off',
    'vitest/no-standalone-expect': 'off',
  },
  overrides: [
    {
      files: ['packages/core/src/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: builtinModules,
            patterns: [
              {
                regex: '(^|/)(apps|vendor)/|^(node:|@effect/platform|@actions/|@octokit/|yaml(?:/|$)|effect/(FileSystem|Path|PlatformError|unstable)(?:/|$))',
                message: 'Keep storage and runtime adapters outside Wiki Core.',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['apps/action/src/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                regex: '(^|/)(apps/cli|cli/src)/|^@opensmallwiki/cli(?:/|$)|^(@opensmallwiki/core$|@opensmallwiki/core/wiki/ports/(claim-committer|page-metadata-projector)|@effect/platform-node/NodeChildProcessSpawner|yaml)(?:/|$)',
                message: 'Keep CLI providers out of the read-only Action.',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['**/*.{ts,tsx,mts,cts}'],
      rules: {
        ...effectTsgo.rules,
        ...concurrencySafety.rules,
        'linteffect/no-async-effect-combinator-callback':
          effectComposition.rules['linteffect/no-async-effect-combinator-callback'],
        'linteffect/no-promise-api-in-effect-logic':
          effectComposition.rules['linteffect/no-promise-api-in-effect-logic'],
        'linteffect/no-throw-in-effect-logic':
          effectComposition.rules['linteffect/no-throw-in-effect-logic'],
        'linteffect/no-try-catch-in-effect-logic':
          effectComposition.rules['linteffect/no-try-catch-in-effect-logic'],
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
  ],
});
