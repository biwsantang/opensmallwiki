import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { comment, counts, marker, render } from "../action/report.mjs"
import { update } from "../src/claims.js"

test("report escapes findings and classifies unknown codes conservatively", () => {
  const report = {
    status: "issues",
    pagesChecked: 1,
    issues: [
      {
        code: "evidence_changed",
        page: "/openwiki/[@user]|x.md",
        resource: "repo://test",
      },
      { code: "unknown" },
    ],
  }
  assert.deepEqual(counts(report), { error: 1, warning: 1 })
  const body = render(report, ".")
  assert.match(body, /&#64;user/)
  assert.match(body, /&#124;/)
  assert.notEqual(marker("."), marker("other"))
})

test("comment paginates, checks author, updates and honours create policy", async () => {
  const requests = []
  const request = async (url, options) => {
    requests.push([url, options])
    if (url.endsWith("/user")) return { ok: false }
    if (url.endsWith("&page=1"))
      return {
        ok: true,
        json: async () =>
          Array.from({ length: 100 }, () => ({
            user: { login: "other" },
            body: marker("."),
          })),
      }
    if (url.endsWith("&page=2"))
      return {
        ok: true,
        json: async () => [
          { id: 4, user: { login: "github-actions[bot]" }, body: marker(".") },
        ],
      }
    return { ok: true }
  }
  const options = {
    api: "https://api.github.com",
    repository: "a/b",
    number: 2,
    token: "x",
    body: "report",
    markerText: marker("."),
    request,
  }
  assert.equal(await comment(options), "updated")
  assert.equal(requests.at(-1)[1].method, "PATCH")
  assert.match(requests.at(-1)[0], /comments\/4$/)
  const empty = async (url) =>
    url.endsWith("/user") ? { ok: false } : { ok: true, json: async () => [] }
  assert.equal(
    await comment({ ...options, request: empty, create: false }),
    "skipped",
  )
  const createRequests = []
  const create = async (url, opts) => {
    createRequests.push([url, opts])
    return url.endsWith("/user")
      ? { ok: false }
      : opts.method === "POST"
        ? { ok: true }
        : { ok: true, json: async () => [] }
  }
  assert.equal(
    await comment({ ...options, request: create, create: true }),
    "posted",
  )
  assert.equal(createRequests.at(-1)[1].method, "POST")
  await assert.rejects(
    comment({ ...options, request: async () => ({ ok: false, status: 403 }) }),
    /403/,
  )
})

test("fail-on controls findings, not execution errors", async (t) => {
  const root = await mkdtemp(
    join(process.env.OPENCODE_TEST_TMP || tmpdir(), "action-policy-"),
  )
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, "workspace"),
    output = join(root, "output"),
    summary = join(root, "summary")
  await mkdir(join(workspace, "openwiki"), { recursive: true })
  await writeFile(join(workspace, "openwiki/a.md"), "# A\n")
  await writeFile(output, "")
  await writeFile(summary, "")
  const run = (fail, rootInput = ".") =>
    spawnSync(process.execPath, [resolve("action/check.mjs")], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        INPUT_ROOT: rootInput,
        INPUT_FAIL_ON: fail,
        INPUT_COMMENT: "false",
      },
      encoding: "utf8",
    })
  assert.equal(run("warning").status, 1)
  assert.equal(run("error").status, 1)
  assert.equal(run("none").status, 0)
  await writeFile(join(workspace, "source.js"), "original\n")
  await update(workspace, "/openwiki/a.md", {
    claims: [{ statement: "A", evidence: [{ resource: "repo://source.js" }] }],
  })
  await writeFile(join(workspace, "source.js"), "changed\n")
  assert.equal(run("warning").status, 1)
  assert.equal(run("error").status, 0)
  assert.equal(run("none").status, 0)
  assert.equal(run("none", "..").status, 1)
  assert.match(await readFile(output, "utf8"), /error-count=1/)
  assert.match(await readFile(summary, "utf8"), /materialized/)
})
