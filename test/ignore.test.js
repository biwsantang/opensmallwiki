import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpenWikiIgnore } from "../src/vendor/openwiki/ignore.js"
import { check, update } from "../src/claims.js"

test("OpenWiki ignore rules use ordered, case-insensitive glob matching", () => {
  const ignore = OpenWikiIgnore.parse(
    "# comment\n/secrets/**\n!secrets/public.txt\n*.log\nbuild/\n",
  )
  assert.equal(ignore.ignores("Secrets/token.txt"), true)
  assert.equal(ignore.ignores("secrets/public.txt"), false)
  assert.equal(ignore.ignores("sub/a.LOG"), true)
  assert.equal(ignore.ignores("build"), false)
  assert.equal(ignore.ignores("build", true), true)
  assert.equal(ignore.ignores("build/a"), true)
})

test("ignored evidence is rejected and existing evidence becomes unresolved", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-ignore-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, "openwiki"))
  await writeFile(join(root, "openwiki/a.md"), "# A\n")
  await writeFile(join(root, "source.js"), "source\n")
  const decisions = {
    claims: [
      {
        statement: "Source exists",
        evidence: [{ resource: "repo://source.js" }],
      },
    ],
  }
  await update(root, "/openwiki/a.md", decisions)
  const before = await readFile(join(root, "openwiki/.claims/a.json"), "utf8")
  await writeFile(join(root, ".openwikiignore"), "source.js\n")
  assert.equal(
    (await check(root, "/openwiki/a.md")).issues[0].code,
    "evidence_unresolved",
  )
  await assert.rejects(update(root, "/openwiki/a.md", decisions), /excluded/u)
  assert.equal(
    await readFile(join(root, "openwiki/.claims/a.json"), "utf8"),
    before,
  )
})
