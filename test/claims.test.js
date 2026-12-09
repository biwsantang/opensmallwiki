import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { check, show, update } from "../src/claims.js"
import { parseJson } from "../src/json.js"

async function fixture(t) {
  const root = await mkdtemp(join(process.env.OPENCODE_TEST_TMP || tmpdir(), "simple-claims-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, "openwiki"), { recursive: true })
  await mkdir(join(root, "src"), { recursive: true })
  await writeFile(join(root, "openwiki/a.md"), "# A\n")
  await writeFile(join(root, "src/a.js"), "one\n")
  await writeFile(join(root, "src/b.js"), "two\n")
  return root
}

test("sparse decisions preserve unspecified Claims and Markdown", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const input = { claims: [
    { statement: "First", evidence: [{ resource: "repo://src/a.js" }] },
    { statement: "Second", evidence: [{ resource: "repo://src/b.js" }] },
  ] }
  const initial = await update(root, page, input)
  const firstId = initial.sidecar.claims[0].id
  const originalSecond = initial.sidecar.claims[1]
  assert.equal((await check(root, page)).status, "ok")
  await writeFile(join(root, "openwiki/a.md"), "# Edited by OpenCode\n")
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.code), ["page_changed"])
  const next = await update(root, page, { claims: [{ id: firstId, statement: "Revised", evidence: [{ resource: "repo://src/a.js" }] }] })
  assert.deepEqual(next.sidecar.claims[1], originalSecond)
  assert.equal(next.sidecar.claims[0].id, firstId)
  assert.equal(await readFile(join(root, "openwiki/a.md"), "utf8"), "# Edited by OpenCode\n")
  assert.equal((await check(root, page)).status, "ok")
  await writeFile(join(root, "src/b.js"), "changed\n")
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.code), ["evidence_changed"])
  await update(root, page, { retractedClaimIds: [firstId] })
  assert.deepEqual((await show(root, page)).sidecar.claims.map(claim => claim.id), [originalSecond.id])
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.code), ["evidence_changed"])
})

test("unsupported existing evidence is preserved and reported, not silently accepted", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const created = await update(root, page, { claims: [
    { statement: "Existing", evidence: [{ resource: "repo://src/a.js" }] },
  ] })
  const path = join(root, "openwiki/.claims/a.json")
  const existing = { ...created.sidecar.claims[0], evidence: [
    { resource: "repo://src/a.js#L1-L2", version: "another-evidence-format" },
  ] }
  await writeFile(path, JSON.stringify({ ...created.sidecar, claims: [existing],
    verification: { by: "earlier-tool", at: "2026-01-01T00:00:00Z" } }))
  assert.equal((await check(root, page)).issues[0].code, "evidence_version_unsupported")
  const before = await readFile(path)
  await assert.rejects(update(root, page, { confirmedClaimIds: [existing.id] }), /Unsupported evidence/)
  assert.deepEqual(await readFile(path), before)
  const unsupportedResource = { ...existing, evidence: [
    { resource: "repo://src/a.js#L1-L2", version: created.sidecar.claims[0].evidence[0].version },
  ] }
  await writeFile(path, JSON.stringify({ ...created.sidecar, claims: [unsupportedResource] }))
  const beforeUnsupportedResource = await readFile(path)
  await assert.rejects(update(root, page, { confirmedClaimIds: [existing.id] }), /whole-file/)
  assert.deepEqual(await readFile(path), beforeUnsupportedResource)
  await writeFile(path, before)
  const result = await update(root, page, { claims: [
    { statement: "New", evidence: [{ resource: "repo://src/b.js" }] },
  ] })
  assert.deepEqual(result.sidecar.claims[0], existing)
  assert.equal(result.sidecar.verification, undefined)
  const checked = await check(root, page)
  assert.equal(checked.status, "issues")
  assert.deepEqual(checked.issues.map(issue => issue.code), ["evidence_version_unsupported"])
})

test("confirmation refreshes evidence while preserving the Claim and unspecified Claims", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const initial = await update(root, page, { claims: [
    { statement: "First", evidence: [{ resource: "repo://src/a.js" }, { resource: "repo://src/b.js" }] },
    { statement: "Second", evidence: [{ resource: "repo://src/a.js" }] },
  ] })
  const [first, second] = initial.sidecar.claims
  await writeFile(join(root, "src/a.js"), "updated\n")
  assert.equal((await check(root, page)).issues.length, 2)
  const cli = resolve("bin/opensmallwiki.js")
  const result = spawnSync(process.execPath, [cli, "update", "--root", root, "--page", page], {
    input: JSON.stringify({ confirmedClaimIds: [first.id] }), encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  const [confirmed, unchanged] = JSON.parse(result.stdout).sidecar.claims
  assert.equal(confirmed.id, first.id)
  assert.equal(confirmed.statement, first.statement)
  assert.equal(confirmed.evidence[0].resource, first.evidence[0].resource)
  assert.notEqual(confirmed.evidence[0].version, first.evidence[0].version)
  assert.deepEqual(confirmed.evidence[1], first.evidence[1])
  assert.deepEqual(unchanged, second)
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.claimId), [second.id])
  await update(root, page, { confirmedClaimIds: [second.id] })
  assert.equal((await check(root, page)).status, "ok")
  await rm(join(root, "src/b.js"))
  const path = join(root, "openwiki/.claims/a.json"), before = await readFile(path)
  await assert.rejects(update(root, page, { confirmedClaimIds: [first.id] }))
  assert.deepEqual(await readFile(path), before)
})

test("invalid decisions and unsafe evidence do not change the sidecar", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const id = (await update(root, page, { claims: [{ statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] })).sidecar.claims[0].id
  const path = join(root, "openwiki/.claims/a.json"), before = await readFile(path)
  for (const decisions of [
    { retractedClaimIds: ["missing"] },
    { claims: [{ id, statement: "A", evidence: [{ resource: "repo://../outside" }] }] },
    { claims: [{ id: "unknown", statement: "Again", evidence: [{ resource: "repo://src/a.js" }] }] },
    { retractedClaimIds: [id], claims: [{ id, statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] },
    { confirmedClaimIds: ["missing"] },
    { confirmedClaimIds: [id, id] },
    { confirmedClaimIds: [id], retractedClaimIds: [id] },
    { confirmedClaimIds: [id], claims: [{ id, statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] },
    { confirmedClaimIds: "invalid" },
    { claims: [{ id, statement: "A", evidence: ["repo://src/a.js"] }] },
    { add: [] },
  ]) {
    await assert.rejects(update(root, page, decisions))
    assert.deepEqual(await readFile(path), before)
  }
  await symlink("a.js", join(root, "src/link.js"))
  await assert.rejects(update(root, page, { claims: [{ statement: "Link", evidence: [{ resource: "repo://src/link.js" }] }] }), /Symlink/)
  assert.deepEqual(await readFile(path), before)
  await assert.rejects(show(root, "/openwiki/../outside.md"))
})

test("whole-file evidence supports dotfiles but not Git metadata or traversal", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  await mkdir(join(root, ".github", "workflows"), { recursive: true })
  await mkdir(join(root, ".git"), { recursive: true })
  await writeFile(join(root, ".github", "workflows", "ci.yml"), "name: CI\n")
  await writeFile(join(root, ".git", "config"), "private\n")
  await update(root, page, { claims: [{ statement: "CI exists", evidence: [{ resource: "repo://.github/workflows/ci.yml" }] }] })
  assert.equal((await check(root, page)).status, "ok")
  const sidecar = join(root, "openwiki/.claims/a.json"), before = await readFile(sidecar)
  for (const resource of ["repo://.git/config", "repo://.GIT/config", "repo://src/.git/config",
    "repo://.github/../.git/config", "repo://src/./a.js", "repo://src//a.js",
    "repo://src\\a.js", "repo://src/a.js#L1", "repo://openwiki/a.md", "repo://OPENWIKI/a.md"]) {
    await assert.rejects(update(root, page, { claims: [{ statement: "Invalid", evidence: [{ resource }] }] }))
    assert.deepEqual(await readFile(sidecar), before)
  }
  await writeFile(join(root, ".github", "workflows", "ci.yml"), "name: Changed\n")
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.code), ["evidence_changed"])
})

test("whole-file evidence hashes raw bytes, including non-UTF-8 files", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const file = join(root, "src/a.js")
  const version = bytes => `repo-file-v1:sha256:${createHash("sha256").update(bytes).digest("hex")}`
  const valid = Buffer.from("ภาษาไทย\n", "utf8")
  await writeFile(file, valid)
  let result = await update(root, page, { claims: [{ statement: "Source", evidence: [{ resource: "repo://src/a.js" }] }] })
  const id = result.sidecar.claims[0].id
  assert.equal(result.sidecar.claims[0].evidence[0].version, version(valid))
  assert.equal(version(valid), version(valid.toString("utf8")))
  const invalid = Buffer.from([0x61, 0xff])
  await writeFile(file, invalid)
  result = await update(root, page, { claims: [{ id, statement: "Source", evidence: [{ resource: "repo://src/a.js" }] }] })
  assert.equal(result.sidecar.claims[0].evidence[0].version, version(invalid))
  assert.notEqual(version(invalid), version(invalid.toString("utf8")))
  await writeFile(file, Buffer.from([0x61, 0xfe]))
  assert.deepEqual((await check(root, page)).issues.map(issue => issue.code), ["evidence_changed"])
})

test("CLI end-to-end reports missing and changed evidence without editing pages", async t => {
  const root = await fixture(t), page = "/openwiki/a.md", cli = resolve("bin/opensmallwiki.js")
  const run = (action, input) => spawnSync(process.execPath, [cli, action, "--root", root, "--page", page],
    { input, encoding: "utf8" })
  assert.equal(run("check").status, 2)
  const added = run("update", JSON.stringify({ claims: [{ statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] }))
  assert.equal(added.status, 0, added.stderr)
  assert.ok(JSON.parse(added.stdout).sidecar.claims[0].id)
  assert.equal(run("check").status, 0)
  await rm(join(root, "src/a.js"))
  const missing = run("check")
  assert.equal(missing.status, 2)
  assert.equal(JSON.parse(missing.stdout).issues[0].code, "evidence_unresolved")
  assert.equal(await readFile(join(root, "openwiki/a.md"), "utf8"), "# A\n")
})

test("ambiguous decisions and sidecars are rejected", async t => {
  const root = await fixture(t), page = "/openwiki/a.md", cli = resolve("bin/opensmallwiki.js")
  assert.deepEqual(parseJson('{"a":[{"id":1},{"id":2}]}'), { a: [{ id: 1 }, { id: 2 }] })
  assert.throws(() => parseJson('{"a":1,"\\u0061":2}'), /Duplicate/)
  const result = spawnSync(process.execPath, [cli, "update", "--root", root, "--page", page],
    { input: '{"claims":[],"\\u0063laims":[]}', encoding: "utf8" })
  assert.equal(result.status, 1)
  assert.equal((await show(root, page)).sidecar, null)
  await update(root, page, { claims: [{ statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] })
  const path = join(root, "openwiki/.claims/a.json")
  const before = await readFile(path, "utf8")
  const ambiguous = before.replace('"schemaVersion": 1,', '"schemaVersion": 1, "schemaVersion": 1,')
  await writeFile(path, ambiguous)
  await assert.rejects(check(root, page), /Duplicate JSON property/)
  await assert.rejects(update(root, page, {}), /Duplicate JSON property/)
  assert.equal(await readFile(path, "utf8"), ambiguous)
})

test("temporary filename collision preserves the existing file and sidecar", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  await update(root, page, { claims: [{ statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] })
  const sidecar = join(root, "openwiki/.claims/a.json")
  const temporary = `${sidecar}.collision.tmp`
  const before = await readFile(sidecar)
  await writeFile(temporary, "existing file\n", { flag: "wx" })
  const script = `
    import crypto from "node:crypto"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    crypto.randomUUID = () => "collision"
    syncBuiltinESMExports()
    const { update } = await import(pathToFileURL(process.argv[1]).href)
    try {
      await update(process.argv[2], "/openwiki/a.md", {})
      process.exitCode = 2
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
  `
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, resolve("src/claims.js"), root],
    { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(await readFile(sidecar), before)
  assert.equal(await readFile(temporary, "utf8"), "existing file\n")
})

test("uncertain sidecar save is reported once without retrying", async t => {
  const root = await fixture(t), page = "/openwiki/a.md"
  const id = (await update(root, page, { claims: [{ statement: "A", evidence: [{ resource: "repo://src/a.js" }] }] })).sidecar.claims[0].id
  const sidecar = join(root, "openwiki/.claims/a.json"), calls = join(root, "rename-calls")
  const before = await readFile(sidecar)
  const cli = resolve("bin/opensmallwiki.js")
  const script = `
    import fs from "node:fs"
    import fsp from "node:fs/promises"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    fsp.rename = async () => { fs.appendFileSync(calls, "rename\\n"); throw new Error("synthetic rename failure") }
    syncBuiltinESMExports()
    process.argv = [process.execPath, cli, "update", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, cli, root, calls], {
    input: JSON.stringify({ claims: [{ id, statement: "Revised", evidence: [{ resource: "repo://src/a.js" }] }] }),
    encoding: "utf8",
  })
  assert.equal(result.status, 3, result.stderr)
  assert.equal(JSON.parse(result.stderr).code, "uncertain")
  assert.match(JSON.parse(result.stderr).error, /inspect sidecar before retrying/i)
  assert.equal(await readFile(calls, "utf8"), "rename\n")
  assert.deepEqual(await readFile(sidecar), before)
  assert.equal((await show(root, page)).sidecar.claims[0].statement, "A")
  // This injected failure occurred before replacement. Other real failures can
  // have different effects, so callers must still inspect the actual sidecar.
})
