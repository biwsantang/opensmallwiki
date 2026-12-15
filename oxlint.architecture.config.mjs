import { defineArchitecture } from 'oxlint-plugin-arch/architecture';
import { defineConfig } from 'oxlint';
import base from './oxlint.config.mjs';

const hosts = ['action', 'cli'];

export const architecture = defineArchitecture({
  root: import.meta.dirname,
  workspaces: {
    action: { root: 'apps/action', source: 'src' },
    cli: { root: 'apps/cli', source: 'src' },
    core: { root: 'packages/core', source: 'src' },
    shared: { root: 'packages/shared-utils', source: 'src' },
    distribution: { root: 'packages/npm-cli' },
  },
  scopes: [
    ...hosts.flatMap((workspace) => [
      { workspace, role: 'inbound', files: ['adapters/inbound/**'] },
      { workspace, role: 'outbound', files: ['adapters/outbound/**'] },
      { workspace, role: 'composition', files: ['infrastructure/*.layer.ts'] },
    ]),
    {
      workspace: 'cli',
      role: 'composition',
      files: ['infrastructure/main.ts'],
    },
    {
      workspace: 'action',
      role: 'startup',
      files: ['index.ts', 'infrastructure/**'],
      exclude: ['infrastructure/*.layer.ts'],
    },
    { workspace: 'core', role: 'domain', files: ['wiki/domain/**'] },
    {
      workspace: 'core',
      role: 'application-service',
      files: ['wiki/application/**/*.service.ts'],
    },
    {
      workspace: 'cli',
      role: 'checkout-errors',
      files: ['adapters/outbound/checkout/*.errors.ts'],
    },
  ],
  rules: [
    {
      id: 'package-exports',
      rule: 'boundaries-workspaces',
      from: {},
      level: 'error',
    },
    {
      id: 'package-exports',
      rule: 'boundaries-workspaces',
      from: { workspace: 'cli', files: ['tests/evidence.test.ts'] },
      level: 'off',
    },
    {
      id: 'inbound-no-outbound',
      rule: 'no-import-from-role',
      from: { role: 'inbound' },
      level: 'error',
      options: { target: 'outbound' },
    },
    {
      id: 'action-startup-no-providers',
      rule: 'no-import-from-role',
      from: { role: 'startup' },
      level: 'error',
      options: { target: 'outbound' },
    },
    {
      id: 'checkout-owns-errors',
      rule: 'no-import-from-role',
      from: {
        workspace: 'cli',
        exclude: [
          'adapters/inbound/**',
          'adapters/outbound/checkout/**',
          'tests/save.test.ts',
        ],
      },
      level: 'error',
      options: { target: 'checkout-errors' },
    },
    {
      id: 'domain-no-application-services',
      rule: 'no-import-from-role',
      from: { role: 'domain' },
      level: 'error',
      options: { target: 'application-service' },
    },
  ],
});

export default defineConfig({
  ...base,
  jsPlugins: [...base.jsPlugins, ...architecture.oxlint.jsPlugins],
  rules: { ...base.rules, ...architecture.oxlint.rules },
});
