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
Effect's `FileSystem` service with the Node filesystem layer. Claims and
evidence paths, Wiki discovery and initialization, and Action file checks
also use Effect's `Path` service with Node's host-platform semantics and
original file URL errors. The Action's entry point provides the Wiki reader
and Node filesystem layer once, sharing them across the Wiki and Claims
checks and the runner file operations. Some boundaries
still use Node APIs: the staged, uninterruptible save protocol, Wiki
instruction-file replacement, Git's `execFile`, and the vendored OpenWiki
resolver. These retain their existing error, output, and cleanup behavior.
`src/wiki/node-instructions.ts` owns the native write, rename, and cleanup
sequence. The initializer plans the replacement and reports its outcome.

The CLI parses its project-specific command and flag syntax in one pass. That
pass preserves the distinction between a bare boolean flag and one followed by
an explicit boolean literal. The parser keeps the accepted aliases locally
and checks the parsed flags against a per-command allowlist before checking
for required arguments. It uses Effect's error channel for argument failures
and does not run an Effect CLI command or start a Node services layer just to
parse arguments.

`oxlint.config.mjs` combines Oxlint's default correctness category, the
Effect-recommended type-aware preset, Cloudflare's shared preset and the
architecture preset. The architecture preset detects the Effect dependency and
enables its Effect rule group as well.
`effect-tsgo oxlint` runs the Effect-enabled backend without patching installed
dependencies, including after `npm ci --ignore-scripts`. Oxfmt checks formatting
separately. The lazy metadata import is needed for the Action to work without
installed YAML. A lint pass does not prove Effect correctness or architectural
quality. The combined presets currently report errors, so the lint check is not
yet passing. The separate Effect language-service diagnostics also report
warnings.

The architecture preset asks code to import Effect subpaths instead of the
`effect` root, while another preset disallows namespace imports. With the
installed `@opsydyn/oxlint-effect` 2.0.1, changing `Effect.gen(...)` to a named
`gen(...)` import also removes the `linteffect/no-try-catch-in-effect-logic`
diagnostic for the same generator body. `tests/packaging/lint.test.js` checks
the `Effect.gen` control and reports whether the named form is covered. The
plugin's [documentation](https://github.com/opsydyn/oxlint-effect#editor-setup-and-missing-diagnostics)
notes that its rules are syntax-only and an unrecognized import is not proof
that code is safe. The project allows the root `effect` import in the
architecture preset so `Effect.gen` remains available to these checks.
Other architecture import restrictions remain enabled.

The presets also disagree on type imports: `arch/types-namespace-import`
requests a namespace for four types from one module, while
`import/no-namespace` rejects that namespace. The project follows the import
preset's named-import policy and disables `arch/types-namespace-import` across
the project; namespace imports remain subject to `import/no-namespace`.

Some Cloudflare diagnostics concern deliberate untrusted-data boundaries.
For example, JSON values and host errors begin as `unknown`, and the record
guard checks an object's shape without reading every property: inspecting
unexpected getters can change validation or failure behavior. Replacing those
types with assertions merely to satisfy lint would not validate the input.
Similarly, preserving an original host failure can require carrying an opaque
cause until the public reporting boundary. These constraints do not make the
remaining lint errors passing or excuse unsafe assertions elsewhere; they
identify behavior that a fix must preserve.

`src/action/report.ts` does not assume a schema for the injected GitHub
comment response. It reads the properties used by the lookup and checks that
the methods it calls are callable. Direct property access is observable for
injected objects with getters or proxies: it must preserve the original
receiver, avoid membership probes, and stop reading once it finds a match.
The Action tests cover these cases, including non-string logins and malformed
responses. `src/shared/property.ts` implements the same property reads for
CLI and uncertain-save error reporting, without asserting a shape for thrown
values. The reflective property access is still reported by Oxlint.
Finding counts use native array `filter` because it skips holes and reads
each visited entry once. Effect's array helper does not preserve those
semantics for sparse or accessor-backed findings; the preference for that
helper remains visible in lint.

The save, package-version, and evidence error schemas retain their original
causes as opaque values. The unwrappers check class identity: `Schema.is` also
accepts Effect's same-name class marker for hot reloading, which is broader
than the existing identity check. The schema and Cloudflare lint diagnostics
for these identity checks remain visible.
Likewise, the JSON parser's result and the original host-error cause are
deliberately untrusted at their boundaries; the Cloudflare preset flags their
`unknown` return types. These findings are still emitted by `npm run lint`.

The architecture preset enables an upstream unstable-API rule for uses such as
Effect's filesystem and test integrations. The TypeScript override in
`oxlint.config.mjs` turns that rule off for Oxlint; `npm run effect:diagnostics`
still reports those uses as warnings. They signal an upgrade-compatibility
risk, not necessarily a defect in the operation being checked.

The Git changes reader uses Node's `execFile` to retain the original process
errors and raw stdout bytes. It runs Git commands in report order and decodes
stdout as strict UTF-8 before reading the NUL-delimited fields. Rename and copy
records consume two path fields; other records consume one. The shared text
validator rejects ASCII control characters in revision inputs without
rejecting non-ASCII characters in Git ref names.

## Write boundary

Only one writer should update a Wiki at a time. A Claims update validates
decisions and evidence before staging the page and sidecar, then replaces the
page followed by the sidecar. There is no transaction across both files and
no custom lock. If a rename fails, the command reports an uncertain outcome:
inspect both files before deciding what to do, and do not automatically retry.

The save stays uninterruptible while filesystem operations are pending.
`src/claims/node-save-files.ts` supplies the native implementation behind
`SaveFiles`. The raw handle lets staging report a close failure as a typed
save failure; Effect's Node filesystem layer reports close failures as
defects. Each staged file handle is released before any rename; if both the
write and close fail, the close error takes precedence. Cleanup only attempts
to remove temporary files this save opened.

The distribution build checks independent files concurrently but applies
updates and removals in order. If a write or removal fails, later operations
do not run and the manifest is not replaced. Oxlint still reports those
sequential awaits.

The Action checks materialized files only. Neither the Action nor the CLI is a
sandbox or a guarantee of complete Wiki freshness or factual correctness.
