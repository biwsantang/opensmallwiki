# OpenSmallWiki

A small, model-free tool for maintaining per-page Wiki Claims. OpenCode (or a
person) researches the repository and edits Markdown; this CLI manages the
corresponding Claims sidecar. It does not generate pages.

This is an independent implementation, not a full OpenWiki lifecycle
replacement. Its sidecar uses a similar version-1 shape, but compatibility with
every OpenWiki version or evidence format is not guaranteed.

## Requirements and workflow

Node.js 20 or later is required. From this checkout, run the CLI with
`node /path/to/opensmallwiki/bin/opensmallwiki.js`; the commands below use the
installed executable name `opensmallwiki`. To install a local checkout into a
directory you choose without publishing it:

```sh
npm install --ignore-scripts --prefix /path/to/cli-install /path/to/opensmallwiki
/path/to/cli-install/node_modules/.bin/opensmallwiki show --root . --page /openwiki/guide/setup.md
```

Alternatively, put `/path/to/cli-install/node_modules/.bin` on your `PATH`.
`--root` defaults to the current directory; `--page` is a path such as
`/openwiki/guide/setup.md`.

1. Edit the Markdown page directly.
2. Inspect its existing Claims:

   ```sh
   opensmallwiki show --root . --page /openwiki/guide/setup.md
   ```

   A missing sidecar is shown as `null`.
3. Submit explicit changes as one JSON object on standard input:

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

   A `claims` entry without an ID adds a Claim with a generated UUID. To revise,
   supply an existing `id`, a replacement `statement`, and the complete
    `evidence` array. Use `confirmedClaimIds` for existing Claims whose
    statements and evidence resources remain unchanged after review; their
    evidence hashes are refreshed from the current files. For example:

    ```json
    { "confirmedClaimIds": ["claim-id"] }
    ```

    Confirmation fails if an evidence file is missing or unsupported.
    `retractedClaimIds` contains existing IDs to remove.
   Unspecified Claims retain their IDs, statements and stored evidence.
   Duplicate decisions and unknown IDs are rejected. Evidence must be existing
   whole files in the repository, expressed as `{ "resource": "repo://path/to/file" }`. Ordinary
   dotfiles such as `repo://.github/workflows/ci.yml` are supported; Git
   metadata and Wiki files are excluded. Paths are literal: percent-encoded
   paths, line ranges and external resources are not supported for new or
   revised Claims. Existing unspecified Claims with other evidence formats
   are preserved, but the checker reports those formats as unsupported rather
   than treating them as current.
4. Check the page:

   ```sh
   opensmallwiki check --root . --page /openwiki/guide/setup.md
   ```

Results are JSON. `check` exits 2 when it detects issues; errors exit 1. An
uncertain sidecar save exits 3: **inspect the sidecar before deciding what to
do; do not automatically retry**. The update command reads at most 1 MiB of
UTF-8 JSON.

The sidecar is stored under `openwiki/.claims/`, with a hash of the current
Markdown bytes and hashes for explicitly added, revised or confirmed file evidence.
Evidence hashes use raw file bytes. OpenWiki 0.9.0 instead decodes file content
as UTF-8 before hashing, so evidence containing invalid UTF-8 can have a
different version even when the file is unchanged.
Existing verification metadata is removed on update. An update—including an
empty one—refreshes the page hash; that alone does not establish that the
page, its Claims or its evidence have been reviewed or are complete. A check
can detect changed files, not determine whether a Claim is true or all relevant
files were included.

**Use one writer at a time** for the Wiki and its Claims. There is no lock or
transaction spanning Markdown and sidecar writes. Path checks reject existing
symlink components, but are not a sandbox or protection against concurrent
filesystem changes.

## Read-only GitHub Action

The composite Action in `action.yml` runs the checker without a model or Git
fetch. The runner must already have Node 20 or later. For example, after
checking out this Action into `path/to/opensmallwiki` and the target repository
into `target`, a workflow can use:

```yaml
- uses: ./path/to/opensmallwiki
  id: wiki
  with:
    root: target
```

The root must resolve within `GITHUB_WORKSPACE`. The Action prints a JSON
report and exposes `status`: `ok`, `empty`, `issues`, or `error`. It fails the
step for `issues` or an error. GitHub's output file must be an existing regular
file outside the workspace.
The Action also rejects output files with multiple hard links to avoid writing
through an alias to a checkout file.

The check covers **materialized, non-hidden files only**: factual Markdown pages
under `openwiki/`, their sidecars and supported whole-file evidence. It reports
missing, invalid or changed items, unsupported file types and orphan sidecars
it can see. Root
`index.md`, `log.md` and `instructions.md` are structural pages and excluded.
Sparse or partial checkouts may omit relevant pages or evidence. For example,
an `ok` result can miss an invalid sidecar excluded by sparse checkout. `ok`
and `empty` are not claims of complete Wiki freshness, source coverage or factual
correctness. The Action is not a sandbox; use a trusted checkout and runner.
The output-path checks are not atomic against concurrent filesystem changes.

## Tests

Run `npm test` in this checkout. Tests use disposable fixtures; they do not
establish hosted GitHub Actions behavior.
