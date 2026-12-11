import { defineConfig } from 'oxlint';
import config from './oxlint.config.mjs';

const isLayoutRule = (rule) =>
  rule.startsWith('arch/layout-') || rule.startsWith('eslint-js/');

const plugins = new Set(['arch', 'eslint-js']);

export default defineConfig({
  plugins: [],
  categories: { correctness: 'off' },
  ignorePatterns: config.ignorePatterns,
  jsPlugins: config.jsPlugins.filter((plugin) => plugins.has(plugin.name)),
  overrides: config.overrides.flatMap(({ files, rules }) => {
    const layout = Object.entries(rules ?? {}).filter(([rule]) =>
      isLayoutRule(rule),
    );
    return layout.length === 0
      ? []
      : [{ files, rules: Object.fromEntries(layout) }];
  }),
});
