import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { update } from "../src/claims.js"

async function snapshot(root, relative = "") {
  const path = join(root, relative),
    info = await lstat(path),
    mode = info.mode & 0o7777
  if (info.isSymbolicLink())
    return [[relative, "link", mode, await readlink(path)]]
  if (info.isFile())
    return [
      [
        relative,
        "file",
        mode,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      ],
    ]
  assert.ok(info.isDirectory(), `Unexpected fixture entry: ${relative}`)
  const result = [[relative, "directory", mode]]
  for (const name of (await readdir(path)).sort())
    result.push(...(await snapshot(root, join(relative, name))))
  return result
}

test("Action reports only materialized pages in a shallow partial sparse checkout", {
  timeout: 30000,
}, async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "claims-partial-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, "source"),
    sparse = join(root, "sparse"),
    full = join(root, "full")
  const home = join(root, "home"),
    output = join(root, "output")
  for (const path of [source, home]) await mkdir(path)
  await mkdir(join(source, "openwiki"))
  await writeFile(join(source, "openwiki", "visible.md"), "# Visible\n")
  await writeFile(join(source, "openwiki", "excluded.md"), "# Excluded\n")
  await writeFile(join(source, "source.js"), "source\n")
  await update(source, "/openwiki/visible.md", {
    claims: [
      { statement: "Visible", evidence: [{ resource: "repo://source.js" }] },
    ],
  })
  await mkdir(join(source, "openwiki", ".claims"), { recursive: true })
  await writeFile(
    join(source, "openwiki", ".claims", "excluded.json"),
    "{invalid json",
  )
  await writeFile(output, "")

  const env = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  }
  // Setup may hydrate the sparse checkout's selected blobs. Observations and
  // the Action itself disable lazy fetching; excluded blobs must stay missing.
  delete env.GIT_NO_LAZY_FETCH
  const noFetch = { ...env, GIT_NO_LAZY_FETCH: "1" }
  const git = (cwd, args, gitEnv = env) => {
    const result = spawnSync("git", args, {
      cwd,
      env: gitEnv,
      encoding: "utf8",
      timeout: 15000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`)
    return result.stdout
  }
  git(source, ["init", "--initial-branch=main"])
  git(source, ["config", "user.name", "Fixture"])
  git(source, ["config", "user.email", "fixture@example.invalid"])
  git(source, ["config", "uploadpack.allowFilter", "true"])
  git(source, ["add", "."])
  git(source, ["commit", "-m", "Disposable fixture"])
  const url = pathToFileURL(source).href
  git(root, [
    "clone",
    "--no-checkout",
    "--depth=1",
    "--filter=blob:none",
    url,
    sparse,
  ])
  git(sparse, [
    "sparse-checkout",
    "set",
    "--no-cone",
    "/openwiki/visible.md",
    "/openwiki/.claims/visible.json",
    "/source.js",
  ])
  git(sparse, ["checkout", "main"])
  git(root, ["clone", "--depth=1", url, full])
  assert.equal(
    git(sparse, ["rev-parse", "--is-shallow-repository"]).trim(),
    "true",
  )
  assert.equal(
    git(sparse, ["config", "--get", "remote.origin.promisor"]).trim(),
    "true",
  )
  const missing = git(
    sparse,
    ["rev-list", "--objects", "--missing=print", "HEAD"],
    noFetch,
  )
    .split("\n")
    .filter((line) => line.startsWith("?"))
    .sort()
  const excludedBlob = git(source, [
    "hash-object",
    "openwiki/.claims/excluded.json",
  ]).trim()
  assert.ok(
    missing.includes(`?${excludedBlob}`),
    "Excluded invalid sidecar blob must be missing",
  )
  const run = (workspace) =>
    spawnSync(process.execPath, [resolve("action/check.mjs")], {
      cwd: workspace,
      env: {
        ...noFetch,
        GITHUB_WORKSPACE: workspace,
        INPUT_ROOT: ".",
        GITHUB_OUTPUT: output,
      },
      encoding: "utf8",
      timeout: 10000,
    })
  const sparseBefore = await snapshot(sparse),
    fullBefore = await snapshot(full)
  const observed = run(sparse)
  assert.ifError(observed.error)
  assert.equal(observed.status, 0, observed.stderr)
  assert.equal(JSON.parse(observed.stdout).status, "ok")
  assert.equal(JSON.parse(observed.stdout).pagesChecked, 1)
  assert.deepEqual(await snapshot(sparse), sparseBefore)
  assert.deepEqual(
    git(sparse, ["rev-list", "--objects", "--missing=print", "HEAD"], noFetch)
      .split("\n")
      .filter((line) => line.startsWith("?"))
      .sort(),
    missing,
  )
  const complete = run(full)
  assert.ifError(complete.error)
  assert.equal(complete.status, 1, complete.stderr)
  const report = JSON.parse(complete.stdout)
  assert.equal(report.status, "issues")
  assert.ok(
    report.issues.some(
      (issue) =>
        issue.page === "/openwiki/excluded.md" &&
        issue.code === "page_check_error",
    ),
  )
  assert.deepEqual(await snapshot(full), fullBefore)
  assert.deepEqual((await readFile(output, "utf8")).match(/^status=.*$/gm), [
    "status=ok",
    "status=issues",
  ])
  t.diagnostic(
    "A passing sparse result covers materialized files only; the same commit contains an excluded invalid sidecar.",
  )
})
