# Architecture

OpenSmallWiki has two delivery interfaces: a CLI and a read-only GitHub
Action. Both compose the same Wiki and Claims operations. Effect is used
within the implementation; directories describe capabilities rather than
the framework.

- `packages/core/src/wiki/domain/model/` owns Wiki rules and data formats, including
  page IDs, the Claims sidecar codec, and metadata projection rules.
- `packages/core/src/wiki/domain/ports/` defines the catalog, claim reader, evidence
  source, and claim committer. `wiki/application/` uses these contracts for Wiki
  listing and checks, and for checking, showing, and updating Claims.
- `apps/cli/src/` owns terminal input and output, the checkout readers and writer,
  YAML parsing and rendering, scaffolding, and working-tree Git operations.
- `apps/action/src/` owns runner input and reporting, read-only checkout readers,
  and GitHub PR comment delivery.
- Each app splits host code into `adapters/inbound/` and `adapters/outbound/`.
  Its `infrastructure/` contains config, Effect layers, and `main.ts`. The app's
  `index.ts` starts that runtime.
- `packages/shared-utils/src/` contains generic helpers for JSON, UTF-8, property
  access, and platform errors. Both library packages expose APIs through `index.ts`.
- Core owns `RepositoryEvidenceResource.ts`, `EvidenceVersion.ts`, and
  `WikiIgnore.ts`. These implement the evidence format, range relocation, and
  ignore rules in TypeScript; the apps own file reads and physical path checks.
  Comments link to the relevant upstream code at a pinned commit, and the
  [OpenWiki MIT notice](licenses/OpenWiki.txt) covers the retained compatibility
  work and fixtures.
- `tests/` contains integration, executable, and packaging tests. Unit tests live
  with the workspace that owns the behavior.
- `tools/` contains development and distribution tooling.

Both apps import Wiki operations and contracts through declared Core exports.
Core has no Node, filesystem, Git, YAML, or GitHub adapter dependencies. Oxlint
guards direct source imports, and the build checks that the Action's emitted
entry and reachable shared chunks exclude CLI-only implementations.

The build takes `apps/cli/src/index.ts` and `apps/action/src/index.ts` as its two entry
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

`wiki-read.service.ts` owns listing, showing, and checking. Its layer captures
the catalog, claim reader, and evidence source from the host layer. Both hosts
call it through the existing `WikiRead` export. Reads and updates share the
evidence scan in `EvidenceChecks.ts`.

`claim-update.service.ts` is composed only in the CLI through the existing
`ClaimUpdates` export. Its method accepts a page target
and decisions. The layer binds the committer, evidence source, metadata
projector, and lazy package-version lookup. The writer reports
`ClaimSaveUncertain` with the original cause, and terminal code renders the
existing diagnostic and exit code. The checkout committer unwraps its private
save failures before returning the ordinary port failure. Metadata policy
returns ordered edits; the CLI applies them to the original YAML document.

App layers merge peer providers and provide them to application layers.
Providers remain visible via `Layer.provideMerge` only where host code also
uses them. The CLI composition root selects the command and its providers
together, after loading startup config and parsing the arguments. It validates
the update input stream before acquiring the write layer.

The Action's startup passes runner settings as data. `action.layer.ts` supplies
`WikiRead`, PR comment delivery, and runner output; the runner gets those
capabilities from Effect. Runner output writes directly to the process streams
so the JSON report and GitHub workflow commands keep their existing format.

Each app supplies Node implementations of Effect's `FileSystem` and `Path`.
The Action composes its checkout catalog, claim reader,
and evidence source alongside the runner's platform services. The CLI adds Wiki
read adapters for list, show, and check, the commit and random providers
for update, the random provider for init, and the process spawner for changes.
Digest remains Node-backed and is supplied to CLI read and update branches
and to the Action, preserving SHA-256 page versions, projected source IDs,
and Action comment markers. The CLI evidence adapter also uses the bound
filesystem and path services to read evidence and ignore rules.

The CLI parses its project-specific command and flag syntax in one pass. That
pass preserves the distinction between a bare boolean flag and one followed by
an explicit boolean literal. The parser keeps the accepted aliases locally
and checks the parsed flags against a per-command allowlist before checking
for required arguments. It uses Effect's error channel for argument failures
and does not run an Effect CLI command or start a Node services layer just to
parse arguments.

`oxlint.config.mjs` uses `@effect/tsgo`'s recommended rules and
`@opsydyn/oxlint-effect`'s concurrency safety group and selected checks for
errors and promises inside Effects. TypeScript adds checks for unsafe `any`
propagation, narrowing assertions, and unhandled or misplaced promises. Test
files reject focused tests.
`effect-tsgo oxlint` runs the Effect-enabled backend without patching installed
dependencies, including after `npm ci --ignore-scripts`. The separate Effect
language-service diagnostics can report warnings even when lint passes.

### Architecture lint pilot

`oxlint.architecture.config.mjs` layers explicit workspace and file roles on
top of the usual lint config. Action startup goes through its layer to reach
providers. Inbound adapters cannot import outbound implementations, including
the checkout's private `save.errors.ts`. Core's domain cannot import application
service files. Workspaces use package exports; the CLI's `evidence.test.ts` is
the narrow white-box exception.

Build and pack the [fork](https://github.com/biwsantang/oxlint-plugin-arch/pull/1)
with `bun run build` and `npm pack --ignore-scripts`. In a disposable checkout
with this repository's dependencies installed, use the pack for the pilot:

```sh
npm install --no-save --ignore-scripts --omit=peer /path/to/oxlint-plugin-arch-0.13.11.tgz
npm exec -- effect-tsgo oxlint --type-aware -c oxlint.architecture.config.mjs \
  apps packages tools tests --deny-warnings
```

The pilot uses a local package until the fork has a published version to pin.
The usual `npm run lint` and CI use the existing config.

Workspace code uses Effect subpaths such as `import * as Effect from
'effect/Effect'`. This keeps `Effect.gen` recognizable to syntax-based rules.
`tests/packaging/lint.test.js` checks Effect diagnostics, TypeScript safety
rules, focused tests, and Node's resolution of Core package subpaths.

`npm run format` uses Oxfmt for TypeScript, JavaScript, and build scripts.
TypeScript uses a 140-column print width; JavaScript keeps 80. Run
`npm run format:check` to verify formatting without writes.

JSON values and host errors begin as `unknown`, and the record
guard checks an object's shape without reading every property: inspecting
unexpected getters can change validation or failure behavior. Replacing those
types with assertions merely to satisfy lint would not validate the input.
Similarly, preserving an original host failure can require carrying an opaque
cause until the public reporting boundary.

Direct Effect callers receive tagged failures. The CLI dispatcher returns
`CliCommandFailure` or `JsonParseFailure`; Wiki reads can fail with
`PageCatalogFailure` or `ClaimReadFailure`. Claim updates distinguish
validation, lookup, projection, and persistence failures. CLI and Action
reporting use the underlying causes where applicable, including the CLI's
distinct exit status for an uncertain save.

`apps/action/src/adapters/outbound/github/PullRequestComments.ts` uses the bundled
`@actions/github` client for PR comments.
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
than the existing identity check.
JSON text is read and written using Effect Schema. Malformed JSON and
unencodable values produce schema diagnostics. For inputs that require unique
keys, syntax validation runs before duplicate-key detection.

The Effect TypeScript-Go preset includes an unstable-API rule for uses such
as Effect's filesystem and test integrations. `oxlint.config.mjs` leaves
that rule off for lint; `npm run effect:diagnostics` still reports those uses
as warnings about upgrade compatibility.

The Git changes reader uses Effect's scoped `ChildProcess` service. It runs
read-only Git commands in report order with optional locking and terminal
prompts disabled. It bounds stdout and stderr independently to 16 MiB and
reports nonzero exits and output-limit failures as typed errors. It decodes
stdout as strict UTF-8 before reading the NUL-delimited fields. Rename and copy
records consume two path fields; other records consume one. The shared text
validator rejects ASCII control characters in revision inputs without
rejecting non-ASCII characters in Git ref names.

## Write boundary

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

The Action checks materialized files only, including any applicable generated
or modified files present in the runner's checkout. A future commit-pinned
GitHub reader could implement the same Wiki ports, but would see the commit's
files rather than the checkout. The current GitHub token input is for PR
comments. Neither the Action nor the CLI is a sandbox or a guarantee of
complete Wiki freshness or factual correctness.
