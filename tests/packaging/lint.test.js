import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

test("configured Effect lint rejects a wrapper but accepts a named operation", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-lint-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  await copyFile("biome.json", join(root, "biome.json"))
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir")
  await mkdir(join(root, "src"))
  const file = join(root, "src", "probe.ts")
  const lint = () =>
    spawnSync(
      resolve("node_modules/.bin/biome"),
      ["lint", "--only=plugin", "--reporter=json", "src/probe.ts"],
      { cwd: root, encoding: "utf8" },
    )

  await writeFile(file, "const io = (work) => Effect.tryPromise(work)\n")
  const invalid = lint()
  assert.equal(invalid.status, 1, invalid.stderr)
  assert.match(
    JSON.parse(invalid.stdout).diagnostics[0].message,
    /Inline this intermediate Effect wrapper/u,
  )

  await writeFile(
    file,
    'const load = Effect.fn("load")(function* () { return yield* Effect.tryPromise(work) })\n',
  )
  const valid = lint()
  assert.equal(valid.status, 0, valid.stderr)
  assert.deepEqual(JSON.parse(valid.stdout).diagnostics, [])
})
