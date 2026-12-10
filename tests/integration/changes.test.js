import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

async function changes(root, baseline) {
  const result = spawnSync(
    process.execPath,
    [
      resolve("dist/cli.js"),
      "changes",
      "--since",
      baseline,
      "--root",
      root,
      "--json",
    ],
    { encoding: "utf8" },
  )
  if (result.status !== 0)
    throw new Error(result.stderr || String(result.error))
  return JSON.parse(result.stdout)
}

test("change report separates committed, staged, unstaged and untracked changes", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-changes-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim()
  git("init")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  await writeFile(join(root, "tracked"), "first\n")
  git("add", "tracked")
  git("commit", "-m", "initial")
  const baseline = git("rev-parse", "HEAD")
  await writeFile(join(root, "committed"), "committed\n")
  git("add", "committed")
  git("commit", "-m", "next")
  await writeFile(join(root, "tracked"), "staged\n")
  git("add", "tracked")
  await writeFile(join(root, "tracked"), "unstaged\n")
  await writeFile(join(root, "new"), "new\n")
  await writeFile(join(root, "secret"), "secret\n")
  await writeFile(join(root, ".openwikiignore"), "secret\n")
  const result = await changes(root, baseline)
  assert.ok(
    result.changes.some(
      (x) => x.scope === "committed" && x.path === "committed",
    ),
  )
  assert.ok(
    result.changes.some((x) => x.scope === "staged" && x.path === "tracked"),
  )
  assert.ok(
    result.changes.some((x) => x.scope === "unstaged" && x.path === "tracked"),
  )
  assert.ok(
    result.changes.some((x) => x.scope === "untracked" && x.path === "new"),
  )
  assert.ok(!result.changes.some((x) => x.path === "secret"))
  await assert.rejects(changes(root, "not-a-real-revision"))
})

test("change report handles renames, deletions and ignored rename endpoints", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-renames-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim()
  git("init")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  await writeFile(join(root, "before"), "renamed content\n")
  await writeFile(join(root, "delete-me"), "deleted content\n")
  await writeFile(join(root, "hide-old"), "hidden origin content\n")
  git("add", ".")
  git("commit", "-m", "initial")
  const baseline = git("rev-parse", "HEAD")
  await rename(join(root, "before"), join(root, "after"))
  await rename(join(root, "hide-old"), join(root, "visible"))
  await rm(join(root, "delete-me"))
  await writeFile(join(root, ".openwikiignore"), "hide-old\n")
  git("add", "-A")

  const result = await changes(root, baseline)
  assert.ok(
    result.changes.some(
      (x) =>
        x.scope === "staged" &&
        x.status.startsWith("R") &&
        x.from === "before" &&
        x.path === "after",
    ),
  )
  assert.ok(
    result.changes.some(
      (x) => x.scope === "staged" && x.status === "D" && x.path === "delete-me",
    ),
  )
  const hiddenOrigin = result.changes.find(
    (x) => x.scope === "staged" && x.path === "visible",
  )
  assert.ok(hiddenOrigin?.status.startsWith("R"))
  assert.equal(Object.hasOwn(hiddenOrigin, "from"), false)
})

test("CLI reports shallow history and refuses a missing baseline", async (t) => {
  const parent = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-shallow-"),
  )
  t.after(() => rm(parent, { recursive: true, force: true }))
  const source = join(parent, "source"),
    clone = join(parent, "clone")
  execFileSync("git", ["init", source], { stdio: "pipe" })
  const git = (...args) =>
    execFileSync("git", args, { cwd: source, stdio: "pipe" }).toString().trim()
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  await writeFile(join(source, "page"), "first\n")
  git("add", ".")
  git("commit", "-m", "initial")
  const missing = git("rev-parse", "HEAD")
  await writeFile(join(source, "page"), "second\n")
  git("commit", "-am", "second")
  execFileSync(
    "git",
    ["clone", "--depth", "1", pathToFileURL(source).href, clone],
    { stdio: "pipe" },
  )
  const cli = resolve("dist/cli.js")
  const invoke = (revision) =>
    spawnSync(
      process.execPath,
      [cli, "changes", "--since", revision, "--root", clone, "--json"],
      {
        encoding: "utf8",
      },
    )
  const result = invoke("HEAD")
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).shallow, true)
  const unavailable = invoke(missing)
  assert.notEqual(unavailable.status, 0)
  assert.ok(JSON.parse(unavailable.stderr).error)
})

test("CLI preserves host errors from Git and ignore loading", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "smallwiki-git-errors-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const args = [
    resolve("dist/cli.js"),
    "changes",
    "--since",
    "HEAD",
    "--root",
    root,
    "--json",
  ]
  const missingGit = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...process.env, PATH: root },
  })
  assert.equal(missingGit.status, 1)
  assert.equal(missingGit.stdout, "")
  const gitError = JSON.parse(missingGit.stderr)
  assert.equal(gitError.code, "ENOENT")
  assert.match(gitError.error, /spawn git ENOENT/u)

  execFileSync("git", ["init", root], { stdio: "pipe" })
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ],
    { cwd: root, stdio: "pipe" },
  )
  await mkdir(join(root, ".openwikiignore"))
  const invalidIgnore = spawnSync(process.execPath, args, { encoding: "utf8" })
  assert.equal(invalidIgnore.status, 1)
  assert.equal(invalidIgnore.stdout, "")
  const ignoreError = JSON.parse(invalidIgnore.stderr)
  assert.equal(ignoreError.code, "EISDIR")
  assert.match(ignoreError.error, /EISDIR/u)
})
