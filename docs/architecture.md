# Architecture

OpenSmallWiki has two delivery interfaces: a CLI and a read-only GitHub
Action. Both compose the same Wiki and Claims operations. Effect is used
within the implementation; directories describe capabilities rather than
the framework.

- `src/cli/` and `src/action/` contain the entry points and interface logic.
- `src/wiki/` owns initialization, materialized page discovery and Git changes.
- `src/claims/` owns per-page operations, decisions, sidecars, metadata and
  coordinated saves.
- `src/evidence/` resolves and checks evidence through the adapted OpenWiki
  implementation in `src/vendor/openwiki/`. Its license and provenance are
  retained there.
- `src/shared/` contains shared primitives. Focused tests live alongside their
  implementations; `tests/` contains integration, executable and package tests.
- `tools/` contains development and distribution tooling.

The build takes `src/cli/main.ts` and `src/action/main.ts` as its two entry
points and writes `dist/`, including shared chunks and a hash manifest. The
distribution is intended to be committed: the Action runs directly from a
checkout without installing dependencies. YAML-backed metadata is loaded only
for updates; the read-only Action does not need it. The npm package bundles
YAML for offline installation. See the README for build and verification
commands.

## Effect boundaries and lint

Wiki discovery, Claims reads, initialization and Action file access use
Effect's `FileSystem` service with the Node filesystem layer. The Action
composes the Wiki and Claims checks as Effects; it does not start a separate
runtime for each page. Some boundaries still use Node APIs: the staged,
uninterruptible save protocol, Git's `execFile`, and the vendored OpenWiki
resolver. Those preserve their existing error, output and cleanup behavior
rather than claiming every operation has been migrated to an Effect platform
service.

`biome.json` enables 26 selected rules from `linteffect` 0.1.3 alongside
Biome's own checks. They include checks for wrapper aliases, manually specified
Effect channels and manual data guards. The full `linteffect/core` preset is
not enabled: its blanket bans on ordinary conditionals, loops, mutable state,
exceptions and dynamic imports would also apply to tests and compatibility
boundaries. The lazy metadata import is needed for the Action to work without
installed YAML. The staging and fragment-assembly rules apply to production
TypeScript, not test fixtures. Two narrow data-guard suppressions preserve
specific validation and property-access behavior; they are documented in the
source. A lint pass does not prove Effect correctness or architectural quality.
The separate Effect language-service diagnostics still report warnings.

## Write boundary

Only one writer should update a Wiki at a time. A Claims update validates
decisions and evidence before staging the page and sidecar, then replaces the
page followed by the sidecar. There is no transaction across both files and
no custom lock. If a rename fails, the command reports an uncertain outcome:
inspect both files before deciding what to do, and do not automatically retry.

The Action checks materialized files only. Neither the Action nor the CLI is a
sandbox or a guarantee of complete Wiki freshness or factual correctness.
