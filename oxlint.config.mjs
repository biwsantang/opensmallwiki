import cloudflare from "@cloudflare/oxlint-config"
import { recommended as effect } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "oxlint"
import { preset as architecture } from "oxlint-plugin-arch/preset"

export default defineConfig({
  extends: [
    architecture({
      root: import.meta.dirname,
      folders: {
        ".": {
          style: { quotes: "double", semicolons: false },
          // Keep Effect.gen visible to syntax-based Effect rules.
          deny: { imports: { effect: false } },
        },
      },
    }),
    cloudflare,
    effect,
  ],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    "src/vendor/**",
    "tests/fixtures/**",
    "dist/**",
  ],
  categories: { correctness: "warn" },
  // Oxfmt owns layout: these preset fixes otherwise undo its output.
  overrides: [
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: {
        // Prefer named imports, as required by import/no-namespace.
        "arch/types-namespace-import": "off",
        // Output and its contract tests may use typographic punctuation.
        "arch/copy-dashes": "off",
        "arch/layout-arrow-body": "off",
        "arch/layout-call-arguments": "off",
        "arch/layout-key-value": "off",
        "arch/layout-object": "off",
        "arch/layout-padding": "off",
        "arch/layout-ternary": "off",
        "eslint-js/indent": "off",
        "eslint-js/padding-line-between-statements": "off",
        "effecttsgo/unstable-api-usage": "off"
      },
    },
    {
      files: ["tools/sync-generated.mjs"],
      rules: {
        // Stop at the first failed mutation before replacing the manifest.
        "eslint/no-await-in-loop": "off",
      },
    },
    {
      files: ["src/**/tests/**", "tests/**"],
      rules: {
        // Fixtures name literal inputs and expected outputs.
        "linteffect/no-string-sentinel-const": "off",
        "effecttsgo/unstable-api-usage": "off",
      },
    },
  ],
})
