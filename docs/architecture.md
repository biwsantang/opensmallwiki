# Architecture

OpenSmallWiki has two delivery interfaces: a CLI and a read-only GitHub
Action. Both compose the same Wiki and Claims operations. Effect is used
within the implementation; directories describe capabilities rather than
the framework.

- `apps/cli/src/` and `apps/action/src/` contain the entry points and interface logic.
- `packages/core/src/wiki/` owns initialization, materialized page discovery and Git changes.
- `packages/core/src/claims/` owns per-page operations, decisions, sidecars, metadata and
  coordinated saves.
- `packages/core/src/evidence/` resolves and checks evidence through the adapted OpenWiki
  implementation in `packages/core/src/vendor/openwiki/`. Its license and provenance are
  retained there.
- `packages/core/src/shared/` contains shared primitives. Focused tests live alongside their
  implementations; `tests/` contains integration, executable and package tests.
- `tools/` contains development and distribution tooling.

Both apps import declared `@opensmallwiki/core` subpaths. The architecture
preset checks the workspace boundaries: core cannot import either app, apps
cannot import each other, and app imports cannot bypass core's exports.

The build takes `apps/cli/src/main.ts` and `apps/action/src/main.ts` as its two entry
points and writes `dist/`, including shared chunks and a hash manifest. The
distribution is intended to be committed: the Action runs directly from a
checkout without installing dependencies. The CLI update module statically
imports YAML-backed metadata. The read-only Action uses the Claims reader
without importing that module. The CLI bundle includes YAML so CLI startup
and updates work even without installed npm dependencies. See the README for
build and verification commands. The npm workspace packages contain sources;
the private root `opensmallwiki` package owns the npm executable and the root
`action.yml` owns the composite Action. Turbo runs the uncached root build once
before distribution tests. Neither installed interface resolves the workspace
packages at runtime.

## Effect boundaries and lint

Wiki discovery, Claims reads, initialization and Action file access use
Effect's `FileSystem` service with the Node filesystem layer. Claims and
evidence paths, Wiki discovery and initialization, and Action file checks
also use Effect's `Path` service with Node's host-platform semantics and
original file URL errors. The Action's entry point provides the Wiki reader
and Node filesystem layer once, sharing them across the Wiki and Claims
checks and the runner file operations. Both entry points supply Effect's
`Digest` service backed by Node, so Claims page versions, projected source IDs,
and Action comment markers keep their existing SHA-256 format. The vendored
OpenWiki resolver still uses Node APIs directly. The Wiki initializer plans
instruction-file replacement and reports its outcome.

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
separately. The separate Effect language-service diagnostics can report
warnings even when lint passes.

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
cause until the public reporting boundary.

Direct Effect callers now receive tagged failures. The CLI dispatcher returns
`CliCommandFailure` or `JsonParseFailure`; Claims readers and updates return
`ClaimsOperationFailure`, and Wiki command adapters return
`WikiOperationFailure`. The original failure remains available as `cause`.
The lower-level Wiki operations keep their existing typed errors. CLI and
Action reporting still use the underlying failures, including the CLI's
distinct exit status for an uncertain save.

`apps/action/src/report.ts` uses the bundled `@actions/github` client for PR comments.
The toolkit reads the runner's event file at startup. Malformed event JSON
fails startup even when PR comments are disabled. Effect Schema validates the
login and each comment page before any write. Invalid responses fail comment delivery without
changing the check result or creating a duplicate comment. The lookup checks
at most 100 pages and updates only a comment with the matching author and marker.

CLI and uncertain-save error reporting read named fields directly from the
original thrown value. These reads preserve inherited properties, getter
receivers, and the CLI's order of observations. The fields remain untrusted.
Finding counts use Effect's array reduction, which delegates to native
`reduce` for arrays. It skips sparse holes, reads each visited entry once,
and does not allocate an intermediate array of warnings.

The save, package-version, and evidence error schemas retain their original
causes as opaque values. The unwrappers check class identity: `Schema.is` also
accepts Effect's same-name class marker for hot reloading, which is broader
than the existing identity check. The schema and Cloudflare lint diagnostics
for these identity checks remain visible.
JSON text is read and written using Effect Schema. Malformed JSON and
unencodable values produce schema diagnostics. For inputs that require unique
keys, syntax validation runs before duplicate-key detection.

The architecture preset enables an upstream unstable-API rule for uses such as
Effect's filesystem and test integrations. The TypeScript override in
`oxlint.config.mjs` turns that rule off for Oxlint; `npm run effect:diagnostics`
still reports those uses as warnings. They signal an upgrade-compatibility
risk, not necessarily a defect in the operation being checked.

The Git changes reader uses Effect's scoped `ChildProcess` service. It runs
read-only Git commands in report order with optional locking and terminal
prompts disabled. It bounds stdout and stderr independently to 16 MiB and
reports nonzero exits and output-limit failures as typed errors. It decodes
stdout as strict UTF-8 before reading the NUL-delimited fields. Rename and copy
records consume two path fields; other records consume one. The shared text
validator rejects ASCII control characters in revision inputs without
rejecting non-ASCII characters in Git ref names.

## Write boundary

The CLI and Action entrypoints provide Effect's Node filesystem and path
layers directly. Wiki page reads depend on the platform-neutral services.
The Action runtime does not include the CLI's Claims save or Git process
services.

Only one writer should update a Wiki at a time. A Claims update validates
decisions and evidence before staging the sidecar. Like upstream OpenWiki,
it writes changed Markdown directly to the existing file, then renames the
staged sidecar into place. The Markdown keeps its inode and permissions, but
a failed or interrupted write can leave it incomplete. There is no transaction
across both files and no custom lock. If the Markdown write or sidecar rename
fails, the command reports an uncertain outcome: inspect both files before
deciding what to do. The command does not automatically retry.

The save stays uninterruptible while filesystem operations are pending.
Claims saves and Wiki instruction replacement open temporary files exclusively
with Effect's `FileSystem` service. Claim IDs and staging names use Effect's
`SecureRandom` service backed by Web Crypto. Each staged file handle closes
before any rename. If both the write and close fail, the scoped close failure
takes precedence. Claims stages a hidden sibling named `.<sidecar>.<uuid>.tmp`,
matching OpenWiki. Cleanup only targets paths the operation opened and calls
Effect's `FileSystem.remove` without recursion. If an empty directory replaces
the temporary file before cleanup, it can be removed; nonempty directories are
not recursively removed.

The distribution build checks independent files concurrently but applies
updates and removals in order. If a write or removal fails, later operations
do not run and the manifest is not replaced. Oxlint still reports those
sequential awaits.

The Action checks materialized files only. Neither the Action nor the CLI is a
sandbox or a guarantee of complete Wiki freshness or factual correctness.
