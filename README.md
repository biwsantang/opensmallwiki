# OpenSmallWiki

**Keep the evidence behind your Markdown wiki current, without an AI agent or model API key.**

OpenSmallWiki is an independent reimplementation of the repository Claims workflow
from [OpenWiki](https://github.com/langchain-ai/openwiki). It takes the part that
tracks factual statements back to repository files and makes it available as a
standalone CLI and a read-only GitHub Action. You write or edit the Markdown and
decide what the Claims should say. The CLI records the evidence and maintains
the sidecar and frontmatter; the Action reports what needs review in CI.

Compatibility targets the tested
[OpenWiki v0.9.0 repository evidence format](#how-claims-and-evidence-work).
Page generation, agent integrations, search, and the visualizer remain
features of upstream OpenWiki.

[Quick start](#quick-start) · [Maintain a page](#keep-your-wiki-current) ·
[Check in GitHub Actions](#read-only-github-action) · [Develop](#development)

## Quick start

### 1. Run the CLI

Use [Node.js 22.19.0 or later](https://nodejs.org/). The CLI is not published
on npm by this project yet. From a checkout of OpenSmallWiki with the
checked-in `dist/` directory, run the CLI directly. It does not need
`node_modules`, even for `update`:

```sh
node /path/to/opensmallwiki/dist/cli.js --help
```

The examples below use the `opensmallwiki` executable name. You can use the
same commands with `node /path/to/opensmallwiki/dist/cli.js` in its place, or
pack and install a local checkout:

```sh
# Run from the OpenSmallWiki checkout.
npm run pack:cli
npm install --global --ignore-scripts ./opensmallwiki-0.1.0.tgz
```

Use the filename printed by `npm run pack:cli` if the version differs. Then change to
the repository that owns the Wiki.

### 2. Initialize or inspect your Wiki

```sh
opensmallwiki init
opensmallwiki list
opensmallwiki check --all
```

`--root` defaults to the current directory. Page IDs start with `/openwiki/`,
for example `/openwiki/guide/setup.md`. For an existing OpenWiki repository, you
can run `list` or `check --all` directly to see which pages and Claims the tool
can read.

`init [path]` uses an existing directory and creates `openwiki/index.md` and
`openwiki/INSTRUCTIONS.md` only when absent; existing Wiki files are preserved.
It creates `AGENTS.md` if missing and maintains its own
`<!-- OPENWIKI:START -->` … `<!-- OPENWIKI:END -->` block. An unambiguous
older OpenSmallWiki block is migrated; conflicting blocks are rejected.
If `CLAUDE.md` exists, it also maintains a block importing `@AGENTS.md`; it
does not create `CLAUDE.md`. Text outside these blocks is preserved. Malformed
or duplicate markers, links and non-regular instruction files are rejected.
Initialization is not a transaction across files; inspect results after an error,
and do not run concurrent writers. `list` does not check evidence hashes;
it reports invalid sidecars and visible discovery issues. `check --all` uses
the same materialized-file scope as the [Action](#read-only-github-action).

## Keep your Wiki current

`opensmallwiki changes --since REV` reports changes from the selected Git commit
to HEAD, followed by staged, unstaged and untracked changes, applying
`.openwikiignore`.
It needs an available baseline in a Git repository; it reports if the repository
is shallow and does not fetch missing history. This is a research aid, not a
guarantee of complete history or Wiki freshness.

1. Create or edit the Markdown page directly, for example `openwiki/guide/setup.md`.
2. Inspect its existing Claims:

   ```sh
   opensmallwiki show --root . --page /openwiki/guide/setup.md
   ```

   A missing sidecar is shown as `null` in JSON output.
3. Submit explicit changes as one JSON object on standard input. Replace the
   example statement and evidence with a file and fact from your repository:

   ```sh
   opensmallwiki update --root . --page /openwiki/guide/setup.md <<'JSON'
   {
     "claims": [
       {
         "statement": "The setup starts in src/setup.js.",
         "evidence": [{ "resource": "repo://src/setup.js" }]
       }
     ],
     "confirmedClaimIds": [],
     "retractedClaimIds": []
   }
   JSON
   ```

   An entry in `claims` without an ID adds a Claim with a generated UUID. To
   revise one, supply its `id`, a replacement `statement`, and the complete
   `evidence` array. Use `confirmedClaimIds` after reviewing existing statements
   and their evidence; confirmation refreshes hashes and fails if the evidence
   is missing or unsupported. Use `retractedClaimIds` to remove existing Claims.
   Unspecified Claims keep their IDs, statements and stored evidence. Duplicate
   decisions and unknown IDs are rejected.

   Before saving, `update` checks the evidence of **all resulting Claims**.
   If anything is changed, unsupported or unresolved, the update fails before
   changing either file. Confirm, revise or retract those Claims as appropriate.
4. Check the page:

   ```sh
   opensmallwiki check --root . --page /openwiki/guide/setup.md
   ```

Add `--json` to a command for machine-readable output. Errors go to stderr,
as JSON when `--json` is set. `update` reads up to 1 MiB of UTF-8 JSON from
stdin. `check` and `list` exit `2` for findings; ordinary errors exit `1`.
An uncertain save exits `3`: **inspect the page and sidecar before retrying**.

## How Claims and evidence work

Evidence points to existing repository files or line ranges, for example
`repo://src/main.js#L10-L24`. Ordinary dotfiles such as
`repo://.github/workflows/ci.yml` are supported; Git metadata and Wiki files
are excluded. Paths may use percent encoding. New or revised Claims do not
accept external resources, and checks report unsupported stored formats.

The sidecar is stored under `openwiki/.claims/`, with a hash of the current
Markdown bytes and hashes for explicitly added, revised or confirmed evidence.
OpenSmallWiki implements the OpenWiki v0.9.0 repository evidence format:
UTF-8-decoded text is hashed, and line-range versions contain relocation
metadata. An unchanged range can move without being reported changed;
confirmation records its new location.
Changed ranges are reported, and ambiguous or missing ranges are unresolved.
Earlier OpenSmallWiki snapshots hashed raw file bytes. Existing evidence for files
with invalid UTF-8 may now report changed. Review and confirm it
to refresh its version. Different invalid byte sequences can decode to the same
replacement character and therefore have the same evidence hash.
The implementation links to pinned upstream source at the compatibility rules.
The upstream MIT notice is in [OpenWiki.txt](docs/licenses/OpenWiki.txt).
Evidence resolution applies `.openwikiignore` rules and local path checks.
Those rules also filter `changes`; they do not constrain other programs.
Each successful `update`, including an empty one, projects the resulting Claim
evidence into the page's OKF `sources` and stamps an `opensmallwiki/<version>`
verification event when Claims remain. It replaces previous OpenWiki or
OpenSmallWiki verification events, preserves other actors and independently
authored sources, and hashes the resulting Markdown. With no Claims it removes
the tool-owned sources and verification. A missing or invalid type is derived as
`Reference`, and a missing title in that case or an invalid title is derived
from the first heading or filename. Other malformed recognized OKF fields and
unparseable YAML are rejected before writing instead of being discarded.
This conservative repair differs from OpenWiki's full repair behavior.
The event records this update, not an independent guarantee of semantic truth,
complete source coverage or Wiki freshness.

**Use one writer at a time** for the Wiki and its Claims. There is no lock or
transaction spanning Markdown and sidecar writes. Path checks reject existing
symlink components, but are not a sandbox or protection against concurrent
filesystem changes.

## Read-only GitHub Action

The composite Action checks the Wiki in the calling repository. It runs with
the runner's Node.js, reads the checkout, and needs no npm install or model
credentials. Save this as `.github/workflows/wiki-claims.yml` in the repository
you want to check. The example pins a preview commit; there is no published
version tag yet.

```yaml
name: Check Wiki Claims
on: [pull_request, workflow_dispatch]
permissions:
  contents: read
jobs:
  wiki:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
      - uses: biwsantang/opensmallwiki@4c677ad33147571b141efc7eb1ad753e34a191f6
        id: wiki
        with:
          root: .
```

For local development of the Action, use `./path/to/opensmallwiki` after
checking it out inside the workflow workspace.

The root must resolve within `GITHUB_WORKSPACE`. The Action prints a JSON
report and writes a job summary. Inputs:

| Input | Default | Meaning |
| --- | --- | --- |
| `root` | `.` | Repository root within the workspace |
| `fail-on` | `warning` | Fail on `warning` or higher, `error` only, or `none` for findings |
| `comment` | `false` | Post or update a pull request comment |
| `comment-on` | `issues` | `issues` creates comments for findings/errors only; `always` also creates them for clean or empty reports. Both update an existing comment. |
| `github-token` | `${{ github.token }}` | Token for comments |

Changed page/evidence, unresolved evidence and orphan sidecars are warnings.
Missing sidecars, invalid data, unsupported evidence formats, skipped symlinks,
unsupported file types and unrecognized findings are errors. The default
`warning` preserves the previous behavior: any finding fails the step. A check
execution error always fails, even with `fail-on: none`. Comment failures do
not change the check outcome.

Outputs are `status` (`ok`, `empty`, `issues`, `error`), `pages-checked`,
`error-count`, `warning-count`, and `comment-status` (`posted`, `updated`,
`skipped`, `failed`). Status describes findings independently of `fail-on`.
Comments require a pull request and `permissions: pull-requests: write`.
Fork PRs normally have a read-only token; if delivery fails, the job summary
remains available. Do not use `pull_request_target` to execute untrusted PR
code. Comment text is limited to 50 findings and a bounded size; the full
report remains in the workflow log. Concurrent runs for the same PR and root
can race when creating or updating comments.

GitHub output and summary files, if set, must be existing regular files
outside the workspace with no hard links.

The check covers **materialized, non-hidden files only**: factual Markdown pages
under `openwiki/`, their sidecars and supported repository evidence. It reports
missing, invalid or changed items, unsupported file types and orphan sidecars
it can see. `index.md`, `log.md` and `instructions.md` are structural pages
and excluded at every Wiki directory level.
Sparse or partial checkouts may omit relevant pages or evidence. For example,
an `ok` result can miss an invalid sidecar excluded by sparse checkout. `ok`
and `empty` are not claims of complete Wiki freshness, source coverage or factual
correctness. The Action is not a sandbox; use a trusted checkout and runner.
The output-path checks are not atomic against concurrent filesystem changes.

## Development

For runtime composition, package boundaries and save behavior, see
[Architecture](docs/architecture.md).

Run `npm test` in this checkout. Node's test runner exercises the distributed
CLI, Action and package through disposable fixtures; Vitest and `@effect/vitest`
exercise the TypeScript internals. Two runners are a testing choice, not an
Effect requirement. These tests do not establish hosted GitHub Actions behavior.

For development, run `npm ci`. Its `prepare` script patches the workspace
TypeScript and Oxlint installations with the Effect language service. Configure
your editor to use the workspace TypeScript version and restart its TypeScript
server after installation. If you use the Oxc VS Code extension, point
`oxc.configPath` at this checkout's `oxlint.config.mjs`; the pinned Oxlint
does not discover that filename automatically. Effect diagnostics remain
enabled in the editor, so an editor with Oxlint integration may report some
diagnostics twice. Patched `tsc` reports Effect warnings without failing
the typecheck; Effect errors still fail it.

For environments that prohibit install scripts, `npm ci --ignore-scripts` is
also supported: `npm run lint` uses the Effect runner without patching. Run
`npm run prepare` later to enable the patched workspace tools.
After patching, run the packaging lint test with `OPENCODE_TEST_EFFECT_PATCH=1`
to verify that plain `tsc` and `oxlint` also report an Effect diagnostic:

```sh
OPENCODE_TEST_EFFECT_PATCH=1 node --test tests/packaging/lint.test.js
```

Run `npm run check` for type-aware Oxlint with `@effect/tsgo` and
`@opsydyn/oxlint-effect`, plus Oxfmt checks. Oxlint warnings fail `check`, as in
pre-commit; the separate Effect diagnostic warnings are advisory.
`npm run format` formats TypeScript,
JavaScript, and build scripts with Oxfmt. Use
`npm run knip` for unused files, exports and
dependencies, and `npm run typecheck` for strict TypeScript. The TypeScript
project includes workspace source and `tests/support/**/*.ts`; the lint command
also checks `tools` and `tests`. Packaging tests probe core's package exports
and type-aware diagnostics for both source and `tests/support`
files. `npm run check` does not replace
`typecheck` or the test suite.
`npm run verify` uses Turborepo to run these checks and the full suite. The
distribution tests wait for one fresh, uncached root build. To inspect the
workspace and task graph:

```sh
npm run verify -- --dry=json
```

### Release versions

The `opensmallwiki` npm package is declared in `packages/npm-cli/`. The root
is private; its version mirrors the CLI workspace for direct `dist/cli.js`
usage. The Action ships from the repository root at the same release tag.

For a user-facing change to either surface, run `npm exec -- changeset` and
select `opensmallwiki`. In the release PR, run `npm run version:packages` to
apply the pending Changesets, update the changelog, and synchronize the
checkout and lockfile versions. After the resulting commit passes CI and
the external Action smoke test, release maintainers use the `vX.Y.Z` tag
and the tested tarball from `publish.yml`.

### Local Git hooks

Install [Lefthook 2.3.2](https://github.com/evilmartians/lefthook/releases/tag/v2.3.2)
and [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)
on `PATH`, then run `npm run hooks:install` from the worktree where you want
hooks enabled. Installation is opt-in per worktree; `npm ci` does not install
Git hooks. The installer leaves existing hooks and custom hook paths alone.

- **Pre-commit** checks formatting and strict type-aware lint for staged source
  files and scans the staged diff for secrets with redacted output. It rejects
  selected source files with unstaged changes so the tools read the staged
  contents. It never formats or stages files for you.
- **Pre-push** scans the commits for each outgoing ref (full reachable history
  for a new ref, no scan for a deletion), then checks the current working tree
  with `npm run verify` and Effect diagnostics. The build can regenerate `dist/`,
  so run verification before committing source changes and include the generated
  bundles. A dirty worktree check is not a check of the exact outgoing commit.
  Fetch full history before pushing from a shallow clone.

Run `npm run verify` from the repository root whenever you want the full suite
without pushing. CI checks the pushed or submitted revision independently,
including generated bundle drift, tests, workflow lint, and secret scanning.
There is no commit-message hook.

`npm run effect:diagnostics` runs the Effect language-service diagnostics
through `@effect/tsgo`. Diagnostics include existing
warnings; errors fail the command, while warnings are reported without failing
CI. Use `npm run effect:diagnostics -- --strict` to fail on warnings too.

To review a lint remediation batch, capture the baseline before editing and
compare it afterward with the same dependency versions and configuration:

```sh
node tools/oxlint-remediation.mjs collect > /path/to/baseline.json
node tools/oxlint-remediation.mjs report --baseline /path/to/baseline.json
node tools/oxlint-remediation.mjs verify --baseline /path/to/baseline.json
```

`verify` reports added and removed findings, counting duplicates and ignoring
line shifts. For a full-project comparison, it also fails if fewer files are
scanned or the rule count changes. Review any changes to the actual file and
rule sets separately. Use `--clean` to fail on remaining findings as well.
The `fix` command previews only allowlisted edits
on explicitly selected files. Review the patch before applying its digest, and
run formatting, typechecking, and the relevant tests afterward. See
`node tools/oxlint-remediation.mjs --help` for the candidate manifest format.

`npm run format`
formats authored JavaScript and TypeScript; generated bundles and upstream
fixtures are excluded. `npm run build` regenerates the
CLI and Action from the TypeScript entry points. The generated entry points share
runtime chunks; `dist/manifest.json` records their content hashes. A
build refuses to overwrite a modified or unrecognized generated file and removes
only obsolete files matching the previous manifest. The Effect and platform
packages share an MIT license; the CLI bundles the ISC-licensed YAML parser.
The Action bundles `@actions/github` and ships its dependency license notices
in `dist/LICENSE.github`.
The build verifies that the corresponding license files ship beside the
generated files. CI also checks workflow files with
actionlint. The Effect lint rules and their limitations are described
in [Architecture](docs/architecture.md#effect-boundaries-and-lint).

TypeScript entry points compose the shared Wiki operations with their own
checkout readers. YAML-backed metadata is statically imported by the CLI's update
module. The read-only Action uses a separate Claims reader, so its bundle can
run directly from a checkout without installing dependencies.

The round-trip fixture includes the complete OpenWiki v0.9.0 quickstart page,
its Claims sidecar and referenced files from the pinned upstream commit. Three
evidence versions in that upstream snapshot differ from the corresponding
source files; the test checks that they are reported and requires explicit
confirmation before updating. This demonstrates a specific compatibility
case, not compatibility with every OpenWiki page or release.
