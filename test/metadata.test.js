import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parse } from "yaml"
import { check, update } from "../src/claims.js"

async function fixture(t) {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "wiki-metadata-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, "openwiki"))
  await writeFile(join(root, "code.js"), "one\ntwo\nthree\n")
  return root
}

function fields(content) {
  return parse(content.match(/^---\n([\s\S]*?)\n---/u)[1])
}

test("update projects sources and verification while retaining authored content", async (t) => {
  const root = await fixture(t),
    page = "/openwiki/a.md",
    file = join(root, "openwiki/a.md")
  await writeFile(
    file,
    `---
type: Guide
title: Original
custom:
  owner: team
sources:
  - id: custom
    resource: https://example.com
    note: preserve
  - id: openwiki-source-old
    resource: repo://old.js
verified:
  - by: human
    at: 2026-01-01T00:00:00Z
  - by: openwiki/0.9.0
    at: 2026-01-01T00:00:00Z
---

# Body remains
`,
  )
  const result = await update(root, page, {
    claims: [
      { statement: "A", evidence: [{ resource: "repo://code.js#L1-L2" }] },
      { statement: "B", evidence: [{ resource: "repo://code.js#L2-L3" }] },
    ],
  })
  const content = await readFile(file, "utf8"),
    metadata = fields(content)
  assert.deepEqual(metadata.custom, { owner: "team" })
  assert.deepEqual(metadata.sources, [
    { id: "custom", resource: "https://example.com", note: "preserve" },
    {
      id: `openwiki-source-${createHash("sha256").update("repo://code.js").digest("hex").slice(0, 24)}`,
      resource: "repo://code.js",
    },
  ])
  assert.deepEqual(metadata.verified, [
    { by: "human", at: "2026-01-01T00:00:00Z" },
    result.sidecar.verification,
  ])
  assert.match(result.sidecar.verification.by, /^opensmallwiki\//u)
  assert.ok(content.endsWith("\n# Body remains\n"))
  assert.equal(
    result.sidecar.pageVersion,
    `sha256:${createHash("sha256").update(content).digest("hex")}`,
  )
  assert.equal((await check(root, page)).status, "ok")
  const removed = await update(root, page, {
    retractedClaimIds: result.sidecar.claims.map((claim) => claim.id),
  })
  const final = fields(await readFile(file, "utf8"))
  assert.deepEqual(final.sources, [
    { id: "custom", resource: "https://example.com", note: "preserve" },
  ])
  assert.deepEqual(final.verified, [
    { by: "human", at: "2026-01-01T00:00:00Z" },
  ])
  assert.equal(removed.sidecar.verification, undefined)
})

test("invalid YAML and unpreservable metadata abort before either file is written", async (t) => {
  const root = await fixture(t),
    file = join(root, "openwiki/a.md"),
    page = "/openwiki/a.md"
  await writeFile(file, "# Valid\n")
  await update(root, page, {
    claims: [{ statement: "A", evidence: [{ resource: "repo://code.js" }] }],
  })
  const sidecar = join(root, "openwiki/.claims/a.json"),
    beforeSidecar = await readFile(sidecar)
  for (const invalid of [
    "---\ntype: [\n---\n# Body\n",
    "---\ntype: Guide\nsources: invalid\n---\n# Body\n",
  ]) {
    await writeFile(file, invalid)
    await assert.rejects(update(root, page, {}))
    assert.equal(await readFile(file, "utf8"), invalid)
    assert.deepEqual(await readFile(sidecar), beforeSidecar)
  }
})

test("update derives missing type and invalid title while preserving other metadata", async (t) => {
  const root = await fixture(t),
    file = join(root, "openwiki/a.md"),
    page = "/openwiki/a.md"
  await writeFile(
    file,
    "---\ntitle: ''\ncustom: keep\n---\n# Useful heading\nBody\n",
  )
  await update(root, page, {})
  let content = await readFile(file, "utf8"),
    metadata = fields(content)
  assert.equal(metadata.type, "Reference")
  assert.equal(metadata.title, "Useful heading")
  assert.equal(metadata.openwiki_generated, true)
  assert.equal(metadata.custom, "keep")
  assert.ok(content.endsWith("# Useful heading\nBody\n"))
  await writeFile(file, "---\ntype: Guide\ntitle: []\n---\n# Revised heading\n")
  await update(root, page, {})
  metadata = fields(await readFile(file, "utf8"))
  assert.equal(metadata.type, "Guide")
  assert.equal(metadata.title, "Revised heading")
  assert.equal(metadata.openwiki_generated, undefined)
})

test("invalid recognized OKF metadata is not silently discarded", async (t) => {
  const root = await fixture(t),
    file = join(root, "openwiki/a.md"),
    page = "/openwiki/a.md"
  await writeFile(file, "# Valid\n")
  await update(root, page, {})
  const sidecar = join(root, "openwiki/.claims/a.json"),
    beforeSidecar = await readFile(sidecar)
  for (const field of [
    "description: ''",
    "resource: 1",
    "timestamp: false",
    "tags: [valid, '']",
    "sources: null",
    "verified: null",
    "generated: {by: author, at: '2026-02-30T00:00:00Z'}",
    "verified: {by: human, at: '2026-01-01'}",
    "status: unknown",
    "stale_after: '2026-01-01T00:00:00'",
  ]) {
    const content = `---\ntype: Guide\n${field}\ncustom: preserve\n---\n# Body\n`
    await writeFile(file, content)
    await assert.rejects(update(root, page, {}), /frontmatter/u, field)
    assert.equal(await readFile(file, "utf8"), content)
    assert.deepEqual(await readFile(sidecar), beforeSidecar)
  }
  const content =
    "---\ntype: Guide\ntags: [valid]\ngenerated: {by: author, at: '2024-02-29T00:00:00+07:00'}\nstatus: draft\nstale_after: '2028-02-29T12:00:00Z'\n---\n# Body\n"
  await writeFile(file, content)
  await update(root, page, {})
  const metadata = fields(await readFile(file, "utf8"))
  assert.deepEqual(metadata.generated, {
    by: "author",
    at: "2024-02-29T00:00:00+07:00",
  })
  assert.equal(metadata.stale_after, "2028-02-29T12:00:00Z")
})

test("a page rename failure reports uncertainty without changing either existing file or retrying", async (t) => {
  const root = await fixture(t),
    file = join(root, "openwiki/a.md"),
    page = "/openwiki/a.md"
  await writeFile(file, "# Body\n")
  const original = await update(root, page, {
    claims: [{ statement: "A", evidence: [{ resource: "repo://code.js" }] }],
  })
  const sidecar = join(root, "openwiki/.claims/a.json"),
    beforePage = await readFile(file),
    beforeSidecar = await readFile(sidecar)
  const calls = join(root, "calls"),
    cli = resolve("bin/opensmallwiki.js")
  const script = `
    import fs from "node:fs"
    import fsp from "node:fs/promises"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    fsp.rename = async () => {
      fs.appendFileSync(calls, "rename\\n")
      throw new Error("synthetic first rename failure")
    }
    syncBuiltinESMExports()
    process.argv = [process.execPath, cli, "update", "--json", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script, cli, root, calls],
    {
      input: JSON.stringify({
        claims: [
          {
            id: original.sidecar.claims[0].id,
            statement: "Revised",
            evidence: [{ resource: "repo://code.js" }],
          },
        ],
      }),
      encoding: "utf8",
    },
  )
  assert.equal(result.status, 3, result.stderr)
  assert.match(JSON.parse(result.stderr).error, /inspect page and sidecar/u)
  assert.equal(await readFile(calls, "utf8"), "rename\n")
  assert.deepEqual(await readFile(file), beforePage)
  assert.deepEqual(await readFile(sidecar), beforeSidecar)
  assert.equal((await check(root, page)).status, "ok")
})

test("a sidecar rename failure after page replacement reports uncertainty without retry", async (t) => {
  const root = await fixture(t),
    file = join(root, "openwiki/a.md"),
    page = "/openwiki/a.md"
  await writeFile(file, "# Body\n")
  const original = await update(root, page, {
    claims: [{ statement: "A", evidence: [{ resource: "repo://code.js" }] }],
  })
  const sidecar = join(root, "openwiki/.claims/a.json"),
    before = await readFile(sidecar)
  const calls = join(root, "calls"),
    cli = resolve("bin/opensmallwiki.js")
  const script = `
    import fs from "node:fs"
    import fsp from "node:fs/promises"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    const rename = fsp.rename
    let count = 0
    fsp.rename = async (...args) => {
      fs.appendFileSync(calls, "rename\\n")
      if (++count === 2) throw new Error("synthetic second rename failure")
      return rename(...args)
    }
    syncBuiltinESMExports()
    process.argv = [process.execPath, cli, "update", "--json", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script, cli, root, calls],
    {
      input: JSON.stringify({
        claims: [
          {
            id: original.sidecar.claims[0].id,
            statement: "Revised",
            evidence: [{ resource: "repo://code.js" }],
          },
        ],
      }),
      encoding: "utf8",
    },
  )
  assert.equal(result.status, 3, result.stderr)
  assert.match(JSON.parse(result.stderr).error, /inspect page and sidecar/u)
  assert.equal(await readFile(calls, "utf8"), "rename\nrename\n")
  assert.deepEqual(await readFile(sidecar), before)
  assert.equal((await check(root, page)).issues[0].code, "page_changed")
})
